import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Match esp32sim's tools/fetch-rom-elfs.sh, extracting only the S3 image.
const release = '20260528';
const archive = `espressif/esp-rom-elfs/releases/download/${release}/esp-rom-elfs-${release}.tar.gz`;
const archiveSha = 'caa463d3cbef2430a5a35847c1d9f2f152403b17a802050927ff60c8da54fe46';
const filename = 'esp32s3_rev0_rom.elf';
const romSha = 'c0ce0f338d1de1bdc6efbef1591779a2a42c1ab7d759d3c6ae8ae63a7dd34cfd';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function download(urls, checksum) {
  for (const url of urls) {
    try {
      const data = execFileSync('curl', ['-fsSL', '--retry', '2', '--retry-all-errors', '--max-time', '90', url], {
        maxBuffer: 8 << 20,
      });
      if (sha256(data) !== checksum) throw new Error(`Checksum mismatch for ${url}`);
      return data;
    } catch (error) {
      console.warn(error.message);
    }
  }
  throw new Error(`Could not download a verified copy of ${urls[0]}`);
}

export function prepareRom(cacheDir) {
  const path = join(cacheDir, filename);
  if (existsSync(path) && sha256(readFileSync(path)) === romSha) return path;
  const input = download([
    'https://github.com/' + archive,
    'https://dl.espressif.com/github_assets/' + archive,
  ], archiveSha);
  const rom = execFileSync('tar', ['-xzOf', '-', filename], { input });
  if (sha256(rom) !== romSha) throw new Error(`${filename} checksum mismatch`);
  writeFileSync(path, rom);
  return path;
}

export function prepareDemo(cacheDir) {
  const name = 'K132-Adv-Cardputer-Adv-UserDemo-V0.3_0x0.bin';
  const url = 'https://github.com/m5stack/M5Cardputer-UserDemo/releases/download/ADV-V0.3/' + name;
  const checksum = '7bb1532427c875445b16186b6139afa371f67ddbdc83ae5bfe4a9089c7883b74';
  const path = join(cacheDir, name);
  if (!existsSync(path) || sha256(readFileSync(path)) !== checksum) {
    writeFileSync(path, download([url], checksum));
  }
  return path;
}
