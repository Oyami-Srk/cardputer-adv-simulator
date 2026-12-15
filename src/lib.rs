#![cfg(target_arch = "wasm32")]

mod board;
mod tf;

use board::{CardputerAdv, Keyboard, SdImage, SdSpi};
use esp32s3::wifi::ApConfig;
use esp_periph::i2s::{PcmPins, PcmSource};
use esp_soc::{SocBus, Stop};
use std::cell::RefCell;
use std::sync::{Arc, Mutex};

const CYCLES_PER_MS: u64 = esp32s3::periph::CPU_HZ / 1000;
const FLASH_BYTES: usize = 8 << 20;

struct Emulator {
    machine: esp32s3::Machine,
    keyboard: Keyboard,
    imu: Arc<Mutex<[f64; 6]>>,
    g0_held: bool,
    microphone_rate: u32,
}

impl Emulator {
    fn boot(
        rom: &[u8],
        flash: &[u8],
        sd: Option<SdImage>,
        area512: bool,
        wifi: Option<ApConfig>,
    ) -> Result<Self, String> {
        if !looks_merged(flash) {
            return Err(
                "请选择不超过 8 MiB 的 ESP32-S3 合并固件（.bin），需包含引导程序、分区表和应用程序"
                    .into(),
            );
        }
        esp_soc::load::check_flash_image::<esp32s3::S3>(flash)?;

        let card = sd.clone().map(SdSpi::from_image).transpose()?;
        let board = CardputerAdv::new(card, area512);
        let keyboard = board.keyboard();
        let imu = board.imu.clone();
        let mut machine = esp32s3::machine([0x44, 0x1b, 0xf6, 0x75, 0xdc, 0xe0]);
        machine.bus.set_psram_size(0)?;
        machine.bus.board = Box::new(board);
        machine.bus.attach_board_devices();
        machine.console.capture = true;
        machine.load_rom(rom)?;
        machine.write_flash(0, flash)?;
        if let Some(ap) = wifi {
            machine.bus.attach_wifi(ap, None)?;
            let tap = esp_soc::netcap::NetTap::default();
            tap.lock().unwrap().enable_live();
            machine.bus.set_net_tap(tap.clone())?;
            machine.net_tap = Some(tap);
        }
        machine.boot_rom();
        Ok(Self {
            machine,
            keyboard,
            imu,
            g0_held: false,
            microphone_rate: 0,
        })
    }

    fn run_for(&mut self, cycles: u64) -> Result<(), String> {
        let target = self.machine.bus.cycles().saturating_add(cycles);
        self.machine.max_cycles = target;
        let mut previous_reset = None;
        loop {
            match self.machine.run(u64::MAX) {
                Stop::Halted if self.machine.bus.cycles() >= target => return Ok(()),
                Stop::SwReset => {
                    let now = self.machine.bus.cycles();
                    if previous_reset == Some(now) {
                        return Err(
                            "firmware is resetting without advancing simulation time".into()
                        );
                    }
                    previous_reset = Some(now);
                    self.reset();
                }
                stop => {
                    return Err(format!(
                        "emulation stopped at {:.3}s: {stop:?}",
                        self.machine.seconds()
                    ))
                }
            }
        }
    }

    fn reset(&mut self) {
        // On ESP32-S3, GPIO0 is the boot strap at bit 3.
        let strap = if self.g0_held { 0x07 } else { 0x0f };
        self.machine.bus.set_strap(strap);
        self.machine.reboot();
    }

    fn g0(&mut self, pressed: bool) {
        self.g0_held = pressed;
        self.machine.bus.gpio_set_input(0, !pressed);
    }

    fn pixels(&self) -> Vec<u16> {
        self.machine
            .bus
            .board_ref()
            .display()
            .expect("Cardputer ADV always has a display")
            .2
    }

    fn external_pixels(&self) -> Option<Vec<u16>> {
        self.machine
            .bus
            .board_ref()
            .extra_display(0, u64::MAX)
            .map(|(_, _, pixels, _)| pixels)
    }
}

#[derive(Default)]
struct Session {
    emulator: Option<Emulator>,
    card: Option<SdImage>,
    bytes: Vec<u8>,
    pixels: Vec<u16>,
}

thread_local! {
    static SESSION: RefCell<Session> = RefCell::new(Session::default());
}

/// Allocate a zeroed input buffer of `len` bytes in WASM memory.
#[no_mangle]
pub extern "C" fn cardputer_alloc(len: usize) -> *mut u8 {
    Box::into_raw(vec![0u8; len].into_boxed_slice()) as *mut u8
}

/// Release a buffer allocated by [`cardputer_alloc`].
///
/// # Safety
/// The pointer and length must be returned by the matching allocation and freed only once.
#[no_mangle]
pub unsafe extern "C" fn cardputer_free(ptr: *mut u8, len: usize) {
    drop(unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(ptr, len)) });
}

fn wifi_config(ssid: &[u8], password: &[u8]) -> Result<Option<ApConfig>, String> {
    if ssid.is_empty() && password.is_empty() {
        return Ok(None);
    }
    if !(1..=32).contains(&ssid.len()) || !(8..=63).contains(&password.len()) {
        return Err("虚拟 Wi-Fi 名称或密码长度无效".into());
    }
    let mut ap = ApConfig::parse("chan=6")?;
    ap.ssid = std::str::from_utf8(ssid).map_err(|e| e.to_string())?.into();
    ap.psk = Some(
        std::str::from_utf8(password)
            .map_err(|e| e.to_string())?
            .into(),
    );
    Ok(Some(ap))
}

/// Boot the ROM and merged flash image, returning zero or the error length in bytes.
///
/// # Safety
/// All four buffers must be non-null and readable for their stated lengths.
/// Empty SSID and password buffers disable the virtual access point.
#[no_mangle]
pub unsafe extern "C" fn cardputer_boot(
    rom: *const u8,
    rom_len: usize,
    flash: *const u8,
    flash_len: usize,
    ssid: *const u8,
    ssid_len: usize,
    password: *const u8,
    password_len: usize,
    mount_tf: u32,
    area512: u32,
    now: f64,
) -> u32 {
    let rom = unsafe { std::slice::from_raw_parts(rom, rom_len) };
    let flash = unsafe { std::slice::from_raw_parts(flash, flash_len) };
    let ssid = unsafe { std::slice::from_raw_parts(ssid, ssid_len) };
    let password = unsafe { std::slice::from_raw_parts(password, password_len) };
    esp_soc::host::set_unix_time_ms(now as u64);
    SESSION.with_borrow_mut(|session| {
        // Release the previous VM (including its generated code) before allocating the next.
        session.emulator = None;
        // Keep the prepared card available to the editor even when booting with an empty slot.
        let card = if mount_tf != 0 {
            session.card.clone()
        } else {
            None
        };
        match wifi_config(ssid, password)
            .and_then(|wifi| Emulator::boot(rom, flash, card, area512 != 0, wifi))
        {
            Ok(emulator) => {
                session.emulator = Some(emulator);
                0
            }
            Err(error) => {
                session.bytes = error.into_bytes();
                session.bytes.len() as u32
            }
        }
    })
}

/// Advance guest time by `milliseconds`, returning zero or the error length in bytes.
#[no_mangle]
pub extern "C" fn cardputer_tick(milliseconds: u32, now: f64) -> usize {
    esp_soc::host::set_unix_time_ms(now as u64);
    SESSION.with_borrow_mut(|session| {
        let Some(emulator) = &mut session.emulator else {
            return 0;
        };
        match emulator.run_for(u64::from(milliseconds) * CYCLES_PER_MS) {
            Ok(()) => 0,
            Err(error) => {
                session.bytes = error.into_bytes();
                session.bytes.len()
            }
        }
    })
}

/// Return the current CPU cycle count, or zero if no emulator is running.
#[no_mangle]
pub extern "C" fn cardputer_cycles() -> f64 {
    SESSION.with_borrow(|s| {
        s.emulator
            .as_ref()
            .map_or(0.0, |e| e.machine.bus.cycles() as f64)
    })
}

/// Drain serial output into the shared byte buffer and return its length.
#[no_mangle]
pub extern "C" fn cardputer_serial() -> usize {
    SESSION.with_borrow_mut(|s| {
        s.bytes = s.emulator.as_mut().map_or_else(Vec::new, |e| {
            e.machine.drain_console();
            std::mem::take(&mut e.machine.console.all)
        });
        s.bytes.len()
    })
}

/// Drain the mono PCM16 wired to ES8311 DSDIN (GPIO42). The output buffer starts with
/// the I2S sample rate (u32 LE), followed by signed little-endian PCM samples.
#[no_mangle]
pub extern "C" fn cardputer_speaker() -> usize {
    SESSION.with_borrow_mut(
        |Session {
             emulator, bytes, ..
         }| {
            let Some(emulator) = emulator else { return 0 };
            let periph = &mut emulator.machine.bus.periph;
            // ESP32-S3 GPIO matrix output signals, I2S0O_SD_OUT and I2S1O_SD_OUT.
            let route = periph.gpio.func_out_sel[42] & 0x3ff;
            if route != 25 {
                periph.i2s0.pcm.clear();
            }
            if route != 30 {
                periph.i2s1.pcm.clear();
            }
            let i2s = match route {
                25 => &mut periph.i2s0,
                30 => &mut periph.i2s1,
                _ => return 0,
            };
            if i2s.pcm.is_empty() {
                return 0;
            }
            bytes.clear();
            bytes.extend_from_slice(&i2s.sample_rate.to_le_bytes());
            for sample in i2s.pcm.drain(..) {
                bytes.extend_from_slice(&sample.to_le_bytes());
            }
            bytes.len()
        },
    )
}

/// Feed the ES8311 ADC output (BCLK GPIO41, WS GPIO43, data GPIO46) with mono PCM16.
/// A zero rate disconnects the input and discards queued samples.
///
/// # Safety
/// With nonzero rate and length, ptr must point to len readable bytes for this call.
#[no_mangle]
pub unsafe extern "C" fn cardputer_microphone(ptr: *const u8, len: usize, rate: u32) {
    if rate != 0
        && (!(8000..=96000).contains(&rate) || len == 0 || len > 8192 || !len.is_multiple_of(2))
    {
        return;
    }
    SESSION.with_borrow_mut(|s| {
        let Some(emulator) = &mut s.emulator else {
            return;
        };
        if rate == 0 && emulator.microphone_rate == 0 {
            return;
        }
        let Some(bank) = emulator.machine.bus.attach_pcm_sources() else {
            return;
        };
        if rate != emulator.microphone_rate {
            bank.inputs.clear();
            emulator.microphone_rate = rate;
            if rate == 0 {
                return;
            }
            let pins = PcmPins::I2s {
                bclk: 41,
                ws: 43,
                data: 46,
            };
            bank.inputs.push(PcmSource::new(rate, pins).ok());
        }
        let Some(source) = bank.inputs.first_mut().and_then(Option::as_mut) else {
            return;
        };
        let bytes = unsafe { std::slice::from_raw_parts(ptr, len) };
        let samples: Vec<_> = bytes
            .as_chunks::<2>()
            .0
            .iter()
            .map(|&sample| [i16::from_le_bytes(sample); 2])
            .collect();
        // Limit live latency when the emulator runs slower than the input clock.
        if source.queued_frames() > rate as usize / 8 {
            source.clear();
        }
        source.push(&samples);
    });
}

/// Drain captured Ethernet frames. The output is a dropped-frame count (u32 LE), then
/// length-prefixed upstream netcap messages (u32 LE length, followed by the message).
#[no_mangle]
pub extern "C" fn cardputer_network() -> usize {
    SESSION.with_borrow_mut(|s| {
        let Some(tap) = s.emulator.as_ref().and_then(|e| e.machine.net_tap.as_ref()) else {
            return 0;
        };
        let mut capture = tap.lock().unwrap();
        let frames = capture.take_live();
        if frames.is_empty() {
            return 0;
        }
        let dropped = std::mem::take(&mut capture.live_dropped) as u32;
        drop(capture);

        s.bytes.clear();
        s.bytes.extend_from_slice(&dropped.to_le_bytes());
        for frame in frames {
            s.bytes
                .extend_from_slice(&(frame.len() as u32).to_le_bytes());
            s.bytes.extend_from_slice(&frame);
        }
        s.bytes.len()
    })
}

/// Return the shared output pointer. Copy the bytes before the next output call.
#[no_mangle]
pub extern "C" fn cardputer_bytes() -> *const u8 {
    SESSION.with_borrow(|s| s.bytes.as_ptr())
}

/// Return pixels for the internal (0) or external display, or null if unavailable.
#[no_mangle]
pub extern "C" fn cardputer_frame(screen: u32) -> *const u16 {
    SESSION.with_borrow_mut(|s| {
        let Some(emulator) = &s.emulator else {
            return std::ptr::null();
        };
        let Some(pixels) = (if screen == 0 {
            Some(emulator.pixels())
        } else {
            emulator.external_pixels()
        }) else {
            return std::ptr::null();
        };
        s.pixels = pixels;
        s.pixels.as_ptr()
    })
}

/// Reboot with the current G0 button state latched as the boot strap.
#[no_mangle]
pub extern "C" fn cardputer_reset() {
    SESSION.with_borrow_mut(|s| {
        if let Some(emulator) = &mut s.emulator {
            emulator.reset();
        }
    });
}

/// Set the active-low G0 input. A nonzero value presses the button.
#[no_mangle]
pub extern "C" fn cardputer_g0(pressed: u32) {
    SESSION.with_borrow_mut(|s| {
        if let Some(emulator) = &mut s.emulator {
            emulator.g0(pressed != 0);
        }
    });
}

/// Set acceleration in g and angular velocity in degrees per second for each axis.
#[no_mangle]
pub extern "C" fn cardputer_imu(ax: f64, ay: f64, az: f64, gx: f64, gy: f64, gz: f64) {
    SESSION.with_borrow(|s| {
        if let Some(emulator) = &s.emulator {
            *emulator.imu.lock().unwrap() = [ax, ay, az, gx, gy, gz];
        }
    });
}

/// Send a key press or release using the keypad scan code.
#[no_mangle]
pub extern "C" fn cardputer_key(code: u8, pressed: u32) {
    SESSION.with_borrow_mut(|s| {
        if let Some(emulator) = &mut s.emulator {
            emulator.keyboard.key(code, pressed != 0);
        }
    });
}

/// Update the touch position in external display pixels and the contact state.
#[no_mangle]
pub extern "C" fn cardputer_touch(x: u16, y: u16, pressed: u32) {
    SESSION.with_borrow_mut(|s| {
        if let Some(emulator) = &mut s.emulator {
            emulator.machine.bus.touch_input(x, y, pressed != 0);
        }
    });
}

/// Prepare the shared TF card. An empty input creates the default FAT32 image.
///
/// # Safety
/// The input pointer must be non-null and readable for len bytes until return.
#[no_mangle]
pub unsafe extern "C" fn cardputer_prepare_tf(area512: u32, ptr: *const u8, len: usize) -> usize {
    let data = unsafe { std::slice::from_raw_parts(ptr, len) };
    SESSION.with_borrow_mut(|s| match tf::card(area512 != 0, data) {
        Ok(card) => {
            s.card = Some(card);
            0
        }
        Err(error) => {
            s.bytes = error.into_bytes();
            s.bytes.len()
        }
    })
}

/// List/read/edit the selected card. A negative length denotes a UTF-8 error.
///
/// # Safety
/// Both pointers must be non-null, even for empty slices. The path and data
/// buffers must remain readable for `path_len` and `len` bytes until return.
#[no_mangle]
pub unsafe extern "C" fn cardputer_edit_tf(
    operation: u32,
    path: *const u8,
    path_len: usize,
    data: *const u8,
    len: usize,
) -> i32 {
    let path = unsafe { std::slice::from_raw_parts(path, path_len) };
    let data = unsafe { std::slice::from_raw_parts(data, len) };
    SESSION.with_borrow_mut(|s| {
        let result = s
            .card
            .as_ref()
            .ok_or_else(|| "TF card slot is empty".to_string())
            .and_then(|image| tf::edit(image, tf::Operation::try_from(operation)?, path, data));
        match result {
            Ok(bytes) => {
                s.bytes = bytes;
                s.bytes.len() as i32
            }
            Err(error) => {
                s.bytes = error.into_bytes();
                -(s.bytes.len() as i32)
            }
        }
    })
}

/// Copy the prepared TF image into the shared buffer and return its byte length.
#[no_mangle]
pub extern "C" fn cardputer_tf() -> usize {
    SESSION.with_borrow_mut(|s| {
        s.bytes = s
            .card
            .as_ref()
            .map_or_else(Vec::new, |image| image.borrow().0.clone());
        s.bytes.len()
    })
}

fn looks_merged(flash: &[u8]) -> bool {
    flash.len() <= FLASH_BYTES
        && flash.first() == Some(&0xe9)
        && flash.get(0x8000..0x8002) == Some(&[0xaa, 0x50])
        && flash.get(0x10000) == Some(&0xe9)
}
