//! Board-side motion source for the upstream BMI270 I²C device.
//! Keep the device's config upload, feature pages, sensor time and reset protocol.
use esp_periph::i2c::I2cDevice;
use esp_soc::devices::{imu_motion::ImuMotion, Bmi270};
use std::sync::{atomic::Ordering::Relaxed, Arc, Mutex};

const STATUS: u8 = 0x03;
const DATA: u8 = 0x0c;
const INT_STATUS_1: u8 = 0x1d;
const ACC_CONF: u8 = 0x40;
const ACC_RANGE: u8 = 0x41;
const GYR_RANGE: u8 = 0x43;
const INT_MAP_DATA: u8 = 0x58;
const INIT_DATA: u8 = 0x5e;
const PWR_CTRL: u8 = 0x7d;
const CMD: u8 = 0x7e;

// Bosch BST-BMI270-DS000-07, sections 4.6 and 4.9. The two sensors
// sample independently. A burst must never mix bytes from different samples.
#[derive(Default)]
struct Channel {
    slot: Option<u64>,
    raw: [u8; 6],
    ready: bool,
    interrupt: bool,
}

impl Channel {
    fn sample(&mut self, cycle: u64, odr: u8, scale: f64, axes: &[f64], mapped: bool) {
        // ODR code 1 = 25/32 Hz, doubling with each successive code.
        let period = (esp32s3::periph::CPU_HZ * 32).div_ceil(25 << (odr - 1));
        let slot = cycle / period;
        if self.slot == Some(slot) {
            return;
        }
        self.slot = Some(slot);
        self.ready = true;
        self.interrupt |= mapped;
        for (bytes, value) in self.raw.as_chunks_mut::<2>().0.iter_mut().zip(axes) {
            bytes.copy_from_slice(&((value * scale).round() as i16).to_le_bytes());
        }
    }
}

pub struct LiveImu {
    device: Bmi270,
    clock: Arc<ImuMotion>,
    samples: Arc<Mutex<[f64; 6]>>,
    first: bool,
    reg: u8,
    config: [u8; 4],
    power: u8,
    mapped: bool,
    acc: Channel,
    gyro: Channel,
}

impl LiveImu {
    /// Connect the emulated BMI270 to the motion clock and shared sensor samples.
    pub fn new(clock: Arc<ImuMotion>, samples: Arc<Mutex<[f64; 6]>>) -> Self {
        let mut imu = Self {
            device: Bmi270::new(clock.clone(), esp32s3::periph::CPU_HZ),
            clock,
            samples,
            first: false,
            reg: 0,
            config: [0; 4],
            power: 0,
            mapped: false,
            acc: Channel::default(),
            gyro: Channel::default(),
        };
        imu.reset();
        imu
    }

    fn reset(&mut self) {
        self.config = [0xa8, 2, 0xa9, 0];
        self.power = 0;
        self.mapped = false;
        self.acc = Channel::default();
        self.gyro = Channel::default();
    }

    fn latch(&mut self) {
        let cycle = self.clock.cycle.load(Relaxed);
        let sample = self.samples.lock().unwrap();
        let [acc, ar, gyro, gr] = self.config;
        if self.power & 4 != 0 && (1..=12).contains(&(acc & 15)) {
            self.acc.sample(
                cycle,
                acc & 15,
                (16384 >> (ar & 3)) as f64,
                &sample[..3],
                self.mapped,
            );
        }
        if self.power & 2 != 0 && (6..=13).contains(&(gyro & 15)) {
            self.gyro.sample(
                cycle,
                gyro & 15,
                16.384 * (1 << (gr & 7).min(4)) as f64,
                &sample[3..],
                self.mapped,
            );
        }
    }

    // The configuration upload port stays selected for the whole burst.
    fn advance(&mut self) -> u8 {
        let reg = self.reg;
        if reg != INIT_DATA {
            self.reg = reg.wrapping_add(1);
        }
        reg
    }
}

impl I2cDevice for LiveImu {
    fn start(&mut self, read: bool) -> bool {
        self.first = !read;
        if read {
            self.latch();
        }
        self.device.start(read)
    }

    fn write(&mut self, byte: u8) -> bool {
        if !self.device.write(byte) {
            return false;
        }
        if self.first {
            self.reg = byte;
            self.first = false;
            return true;
        }
        match self.advance() {
            CMD if byte == 0xb6 => self.reset(),
            reg @ ACC_CONF..=GYR_RANGE => {
                self.config[(reg - ACC_CONF) as usize] = byte;
                if reg <= ACC_RANGE {
                    self.acc = Channel::default();
                } else {
                    self.gyro = Channel::default();
                }
            }
            PWR_CTRL => {
                if byte & 4 == 0 {
                    self.acc = Channel::default();
                }
                if byte & 2 == 0 {
                    self.gyro = Channel::default();
                }
                self.power = byte;
            }
            INT_MAP_DATA => self.mapped = byte & 0x44 != 0,
            _ => {}
        }
        true
    }

    fn read(&mut self) -> u8 {
        let original = self.device.read();
        match self.advance() {
            STATUS => {
                (original & 0x3f) | ((self.acc.ready as u8) << 7) | ((self.gyro.ready as u8) << 6)
            }
            INT_STATUS_1 => {
                (original & 0x3f)
                    | ((std::mem::take(&mut self.acc.interrupt) as u8) << 7)
                    | ((std::mem::take(&mut self.gyro.interrupt) as u8) << 6)
            }
            reg @ DATA..=0x17 => {
                let i = (reg - DATA) as usize;
                let channel = if i < 6 { &mut self.acc } else { &mut self.gyro };
                channel.ready = false;
                channel.raw[i % 6]
            }
            _ => original,
        }
    }

    fn stop(&mut self) {
        self.device.stop();
    }
}
