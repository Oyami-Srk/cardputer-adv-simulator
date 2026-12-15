use esp_periph::sdmmc::{MemStore, SdCard, SdStore};
use std::cell::RefCell;
use std::collections::VecDeque;
use std::io::{Cursor, Write};
use std::rc::Rc;

const BLOCK: usize = 512;

pub type SdImage = Rc<RefCell<MemStore>>;

struct SharedImage(SdImage);

impl SdStore for SharedImage {
    fn len(&self) -> u64 {
        self.0.borrow().len()
    }

    fn read(&mut self, lba: u64, data: &mut [u8; BLOCK]) -> std::io::Result<()> {
        self.0.borrow_mut().read(lba, data)
    }

    fn write(&mut self, lba: u64, data: &[u8; BLOCK]) -> std::io::Result<()> {
        self.0.borrow_mut().write(lba, data)
    }

    fn erase(&mut self, lo: u64, hi: u64) -> std::io::Result<()> {
        self.0.borrow_mut().erase(lo, hi)
    }
}

pub struct SdSpi {
    card: SdCard,
    idle: bool,
    app_cmd: bool,
    frame: Vec<u8>,
    reply: VecDeque<u8>,
    write: Option<(u64, bool)>,
    write_buf: Vec<u8>,
    read_next: Option<u64>,
}

impl SdSpi {
    /// Format a 64 MiB FAT32 image with optional AREA512 touch calibration.
    pub fn blank_image(area512: bool) -> Result<SdImage, String> {
        let mut image = vec![0; 64 << 20];
        let options = fatfs::FormatVolumeOptions::new()
            .fat_type(fatfs::FatType::Fat32)
            .bytes_per_cluster(512)
            .volume_label(*b"CARDPUTER  ");
        fatfs::format_volume(Cursor::new(&mut image), options)
            .map_err(|err| format!("format virtual TF card: {err}"))?;
        if area512 {
            seed_touch_calibration(&mut image)
                .map_err(|err| format!("seed AREA512 touch calibration: {err}"))?;
        }
        Ok(Rc::new(RefCell::new(MemStore(image))))
    }

    /// Attach the shared card image to an SPI SD card.
    pub fn from_image(image: SdImage) -> Result<Self, String> {
        Ok(Self {
            card: SdCard::new(Box::new(SharedImage(image)))?,
            idle: true,
            app_cmd: false,
            frame: Vec::with_capacity(6),
            reply: VecDeque::new(),
            write: None,
            write_buf: Vec::with_capacity(BLOCK + 3),
            read_next: None,
        })
    }

    /// Discard pending transfers when chip select is released.
    pub fn deselect(&mut self) {
        self.frame.clear();
        self.reply.clear();
        self.read_next = None;
        self.write = None;
        self.write_buf.clear();
    }

    fn data(&mut self, bytes: &[u8]) {
        let mut crc = 0u16;
        for &byte in bytes {
            crc ^= u16::from(byte) << 8;
            for _ in 0..8 {
                crc = (crc << 1) ^ if crc & 0x8000 != 0 { 0x1021 } else { 0 };
            }
        }
        self.reply.extend([0xff, 0xfe]);
        self.reply.extend(bytes.iter().copied());
        self.reply.extend(crc.to_be_bytes());
    }

    fn read_block(&mut self, lba: u64) -> bool {
        let mut buffer = [0; BLOCK];
        if lba < self.card.blocks() && self.card.store().read(lba, &mut buffer).is_ok() {
            self.data(&buffer);
            true
        } else {
            self.reply.push_back(0x08);
            false
        }
    }

    fn command(&mut self) {
        let cmd = self.frame[0] & 63;
        let arg = u32::from_be_bytes(self.frame[1..5].try_into().unwrap());
        let app = std::mem::take(&mut self.app_cmd);
        self.reply.clear();
        self.reply.push_back(0xff);
        let ready = u8::from(self.idle);
        match (cmd, app) {
            (0, _) => {
                self.idle = true;
                self.reply.push_back(1);
            }
            (8, _) => {
                self.reply.push_back(ready);
                self.reply.extend((arg & 0xfff).to_be_bytes());
            }
            (55, _) => {
                self.app_cmd = true;
                self.reply.push_back(ready);
            }
            (41, true) => {
                self.idle = false;
                self.reply.push_back(0);
            }
            (58, _) => {
                let ocr: u32 = if self.idle { 0x00ff8000 } else { 0xc0ff8000 };
                self.reply.push_back(ready);
                self.reply.extend(ocr.to_be_bytes());
            }
            (16 | 59, _) => self.reply.push_back(ready),
            (9, _) => {
                self.reply.push_back(ready);
                self.data(&self.card.csd().to_be_bytes());
            }
            (10, _) => {
                self.reply.push_back(ready);
                self.data(&self.card.cid().to_be_bytes());
            }
            (13, true) => {
                self.reply.extend([ready, 0]);
                self.data(&[0; 64]);
            }
            (13, false) => self.reply.extend([ready, 0]),
            (51, true) => {
                self.reply.push_back(ready);
                self.data(&[2, 5, 0, 0, 0, 0, 0, 0]);
            }
            (6, false) => {
                self.reply.push_back(ready);
                self.data(&[0; 64]);
            }
            (17 | 18, _) if !self.idle => {
                self.reply
                    .push_back(if u64::from(arg) < self.card.blocks() {
                        0
                    } else {
                        0x20
                    });
                if u64::from(arg) < self.card.blocks()
                    && self.read_block(u64::from(arg))
                    && cmd == 18
                {
                    self.read_next = Some(u64::from(arg) + 1);
                }
            }
            (12, _) => {
                self.read_next = None;
                self.reply.extend([0, 0xff]);
            }
            (23, true) => self.reply.push_back(ready),
            (24 | 25, _) if !self.idle && u64::from(arg) < self.card.blocks() => {
                self.reply.push_back(0);
                self.write = Some((u64::from(arg), cmd == 25));
            }
            _ => self.reply.push_back(ready | 4),
        }
        self.frame.clear();
    }

    fn byte(&mut self, out: u8) -> u8 {
        if self.reply.is_empty() && self.frame.is_empty() && out == 0xff {
            if let Some(lba) = self.read_next.take() {
                if self.read_block(lba) {
                    self.read_next = Some(lba + 1);
                }
            }
        }
        let incoming = self.reply.pop_front().unwrap_or(0xff);
        if let Some((lba, multi)) = self.write {
            if self.write_buf.is_empty() {
                if multi && out == 0xfd {
                    self.write = None;
                } else if out == if multi { 0xfc } else { 0xfe } {
                    self.write_buf.push(out);
                }
            } else {
                self.write_buf.push(out);
                if self.write_buf.len() == BLOCK + 3 {
                    let block = self.write_buf[1..1 + BLOCK].try_into().unwrap();
                    let ok =
                        lba < self.card.blocks() && self.card.store().write(lba, block).is_ok();
                    self.reply.extend([if ok { 0x05 } else { 0x0d }, 0, 0xff]);
                    self.write = (ok && multi).then_some((lba + 1, true));
                    self.write_buf.clear();
                }
            }
        } else if !self.frame.is_empty() || out & 0xc0 == 0x40 {
            self.frame.push(out);
            if self.frame.len() == 6 {
                self.command();
            }
        }
        incoming
    }

    /// Exchange SPI bytes with the selected card.
    pub fn transfer(&mut self, tx: &[u8], rx: &mut [u8]) {
        for i in 0..tx.len().max(rx.len()) {
            let byte = self.byte(tx.get(i).copied().unwrap_or(0xff));
            if let Some(slot) = rx.get_mut(i) {
                *slot = byte;
            }
        }
    }
}

fn seed_touch_calibration(image: &mut [u8]) -> std::io::Result<()> {
    let filesystem = fatfs::FileSystem::new(Cursor::new(image), fatfs::FsOptions::new())?;
    {
        let root = filesystem.root_dir();
        root.create_dir("Area512_data")?;
        let etc = root.create_dir("Area512_data/etc")?;
        let mut file = etc.create_file("touch.cal")?;
        // Match the three points requested by the AREA512 firmware's calibration UI.
        for (x, y) in [(24, 40), (295, 40), (24, 215)] {
            let (raw_x, raw_y) = super::touch_raw(x, y);
            writeln!(file, "{raw_x} {raw_y}")?;
        }
        file.flush()?;
    }
    filesystem.unmount()
}
