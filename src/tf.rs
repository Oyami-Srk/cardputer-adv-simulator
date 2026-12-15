use crate::board::{SdImage, SdSpi};
use esp_periph::sdmmc::MemStore;
use serde_json::json;
use std::cell::RefCell;
use std::io::{self, Cursor, Read, Write};
use std::rc::Rc;

const MAX_IMAGE: usize = 256 << 20;

/// Load a TF image or create a default FAT32 volume for empty input.
pub fn card(area512: bool, data: &[u8]) -> Result<SdImage, String> {
    if data.is_empty() {
        return SdSpi::blank_image(area512);
    }
    if data.len() > MAX_IMAGE || !data.len().is_multiple_of(512) {
        return Err("TF 镜像须为完整的 512 字节扇区，且不超过 256 MiB".into());
    }
    Ok(Rc::new(RefCell::new(MemStore(data.to_vec()))))
}

// Try the whole device first (the default FAT32 image), then a primary FAT partition in an MBR.
fn filesystem(image: &mut [u8]) -> io::Result<fatfs::FileSystem<Cursor<&mut [u8]>>> {
    let mut partitions = vec![(0, image.len())];
    if image.get(510..512) == Some(&[0x55, 0xaa]) {
        for entry in image[446..510].as_chunks::<16>().0 {
            if !matches!(entry[4], 1 | 4 | 6 | 0x0b | 0x0c | 0x0e) {
                continue;
            }
            let start = u32::from_le_bytes(entry[8..12].try_into().unwrap()) as u64 * 512;
            let size = u32::from_le_bytes(entry[12..16].try_into().unwrap()) as u64 * 512;
            if start != 0 && size != 0 && start + size <= image.len() as u64 {
                partitions.push((start as usize, (start + size) as usize));
            }
        }
    }
    for (start, end) in partitions {
        // Probe with a read-only cursor so a rejected candidate cannot change the image.
        let cursor = Cursor::new(&image[start..end]);
        if fatfs::FileSystem::new(ReadOnly(cursor), fatfs::FsOptions::new()).is_ok() {
            return fatfs::FileSystem::new(
                Cursor::new(&mut image[start..end]),
                fatfs::FsOptions::new(),
            );
        }
    }
    Err(io::Error::other("找不到可编辑的 FAT 文件系统"))
}

struct ReadOnly<T>(T);
impl<T: Read> Read for ReadOnly<T> {
    fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
        self.0.read(bytes)
    }
}
impl<T: io::Seek> io::Seek for ReadOnly<T> {
    fn seek(&mut self, pos: io::SeekFrom) -> io::Result<u64> {
        self.0.seek(pos)
    }
}
impl<T> Write for ReadOnly<T> {
    fn write(&mut self, _: &[u8]) -> io::Result<usize> {
        Err(io::ErrorKind::PermissionDenied.into())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn valid_segment(segment: &str) -> bool {
    !segment.is_empty()
        && !segment.starts_with(' ')
        && !segment.ends_with([' ', '.'])
        && segment.encode_utf16().count() <= 255
        && !segment
            .chars()
            .any(|c| c.is_control() || "\"*/:<>?\\|".contains(c))
}

#[derive(PartialEq, Eq)]
pub enum Operation {
    List,
    Read,
    Upload,
    Mkdir,
    Rename,
    Remove,
}

impl TryFrom<u32> for Operation {
    type Error = &'static str;

    fn try_from(code: u32) -> Result<Self, Self::Error> {
        // WASM operation codes are shared with web/tf-editor.mjs.
        match code {
            0 => Ok(Self::List),
            1 => Ok(Self::Read),
            2 => Ok(Self::Upload),
            3 => Ok(Self::Mkdir),
            4 => Ok(Self::Rename),
            5 => Ok(Self::Remove),
            _ => Err("Invalid TF file operation"),
        }
    }
}

/// Run a FAT operation and return a JSON listing, file bytes, or an empty buffer.
pub fn edit(
    image: &SdImage,
    operation: Operation,
    path: &[u8],
    data: &[u8],
) -> Result<Vec<u8>, String> {
    let path = std::str::from_utf8(path).map_err(|e| e.to_string())?;
    if (path.is_empty() && operation != Operation::List)
        || (!path.is_empty() && !path.split('/').all(valid_segment))
    {
        return Err("文件路径无效".into());
    }

    let mut storage = image.borrow_mut();
    let fs = filesystem(&mut storage.0).map_err(|e| e.to_string())?;
    let result = (|| -> io::Result<Vec<u8>> {
        let root = fs.root_dir();
        match operation {
            Operation::List => {
                let folder = if path.is_empty() {
                    root
                } else {
                    root.open_dir(path)?
                };
                let mut entries = Vec::new();
                for entry in folder.iter() {
                    let entry = entry?;
                    let name = entry.file_name();
                    if name != "." && name != ".." {
                        entries.push(
                            json!({"name": name, "directory": entry.is_dir(), "size": entry.len()}),
                        );
                    }
                }
                Ok(serde_json::to_vec(
                    &json!({"format": format!("{:?}", fs.fat_type()), "entries": entries}),
                )?)
            }
            Operation::Read => {
                let mut bytes = Vec::new();
                root.open_file(path)?.read_to_end(&mut bytes)?;
                Ok(bytes)
            }
            Operation::Upload => {
                match root.open_file(path) {
                    Ok(_) => return Err(io::Error::other("已有同名文件")),
                    Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
                    Err(_) => {}
                }
                let mut file = root.create_file(path)?;
                if let Err(error) = file.write_all(data).and_then(|_| file.flush()) {
                    drop(file);
                    root.remove(path)?;
                    return Err(error);
                }
                Ok(Vec::new())
            }
            Operation::Mkdir => {
                root.create_dir(path)?;
                Ok(Vec::new())
            }
            Operation::Rename => {
                let name = std::str::from_utf8(data).map_err(io::Error::other)?;
                if !valid_segment(name) {
                    return Err(io::Error::other("文件名无效"));
                }
                let parent = path.rsplit_once('/').map_or("", |(parent, _)| parent);
                let target = if parent.is_empty() {
                    root.clone()
                } else {
                    root.open_dir(parent)?
                };
                root.rename(path, &target, name)?;
                Ok(Vec::new())
            }
            Operation::Remove => {
                root.remove(path)?;
                Ok(Vec::new())
            }
        }
    })();
    let unmount = fs.unmount();
    result
        .and_then(|bytes| unmount.map(|_| bytes))
        .map_err(|e| e.to_string())
}
