use esp_periph::i2c::I2cDevice;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::sync::{Arc, Mutex};

pub struct RtcState {
    registers: [u8; 0x13],
    base_seconds: i64,
    base_cycle: u64,
}

impl Default for RtcState {
    fn default() -> Self {
        let seconds = (esp_soc::host::unix_time_ms() / 1000) as i64;
        let base_seconds = seconds.clamp(946684800, 7258118399);
        let mut state = Self {
            registers: [0; 0x13],
            base_seconds,
            base_cycle: 0,
        };
        state.registers[0x0e] = 0x1c;
        state.registers[0x0f] = 0x08;
        state.registers[0x11] = 25;
        state
    }
}

fn bcd(value: i64) -> u8 {
    ((value / 10) as u8) << 4 | ((value % 10) as u8)
}

fn decimal(byte: u8) -> Option<i64> {
    let (tens, ones) = (byte >> 4, byte & 15);
    (tens < 10 && ones < 10).then(|| i64::from(tens * 10 + ones))
}

fn month_days(year: i64, month: i64) -> i64 {
    match month {
        2 => 28 + i64::from(year % 4 == 0 && (year % 100 != 0 || year % 400 == 0)),
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

impl RtcState {
    fn clock(&self, cycle: u64) -> [u8; 7] {
        let elapsed = cycle.saturating_sub(self.base_cycle) / esp32s3::periph::CPU_HZ;
        let seconds = self.base_seconds + elapsed as i64;
        let absolute_day = seconds.div_euclid(86400);
        let mut day = absolute_day;
        let mut year = 1970;
        loop {
            let year_days = 337 + month_days(year, 2);
            if day < year_days {
                break;
            }
            day -= year_days;
            year += 1;
        }
        let mut month = 1;
        while day >= month_days(year, month) {
            day -= month_days(year, month);
            month += 1;
        }
        let hour = seconds.div_euclid(3600).rem_euclid(24);
        let hour_reg = if self.registers[2] & 0x40 != 0 {
            0x40 | if hour >= 12 { 0x20 } else { 0 } | bcd((hour + 11) % 12 + 1)
        } else {
            bcd(hour)
        };
        [
            bcd(seconds.rem_euclid(60)),
            bcd(seconds.div_euclid(60).rem_euclid(60)),
            hour_reg,
            ((absolute_day + 4).rem_euclid(7) + 1) as u8,
            bcd(day + 1),
            bcd(month) | if year >= 2100 { 0x80 } else { 0 },
            bcd(year % 100),
        ]
    }

    fn set_clock(&mut self, cycle: u64) -> Option<()> {
        let r = &self.registers;
        let seconds = decimal(r[0] & 0x7f)?;
        let minutes = decimal(r[1] & 0x7f)?;
        let hour = if r[2] & 0x40 != 0 {
            let h = decimal(r[2] & 0x1f)?;
            if !(1..=12).contains(&h) {
                return None;
            }
            h % 12 + if r[2] & 0x20 != 0 { 12 } else { 0 }
        } else {
            decimal(r[2] & 0x3f)?
        };
        let day = decimal(r[4] & 0x3f)?;
        let month = decimal(r[5] & 0x1f)?;
        let year = 2000 + decimal(r[6])? + if r[5] & 0x80 != 0 { 100 } else { 0 };
        if hour > 23
            || seconds > 59
            || minutes > 59
            || !(1..=12).contains(&month)
            || !(1..=month_days(year, month)).contains(&day)
        {
            return None;
        }
        let days = (1970..year).map(|y| 337 + month_days(y, 2)).sum::<i64>()
            + (1..month).map(|m| month_days(year, m)).sum::<i64>()
            + day
            - 1;
        self.base_seconds = days * 86400 + hour * 3600 + minutes * 60 + seconds;
        self.base_cycle = cycle;
        Some(())
    }
}

/// DS3231 time snapshot on START, with BCD time/calendar plus control and status.
pub struct Rtc {
    state: Arc<Mutex<RtcState>>,
    cycles: Arc<AtomicU64>,
    snapshot: [u8; 7],
    pointer: u8,
    addressing: bool,
    time_written: bool,
}

impl Rtc {
    /// Create an RTC backed by shared state and the virtual cycle counter.
    pub fn new(state: Arc<Mutex<RtcState>>, cycles: Arc<AtomicU64>) -> Self {
        Self {
            state,
            cycles,
            snapshot: [0; 7],
            pointer: 0,
            addressing: true,
            time_written: false,
        }
    }
}

impl I2cDevice for Rtc {
    fn start(&mut self, read: bool) -> bool {
        self.addressing = !read;
        let state = self.state.lock().unwrap();
        self.snapshot = state.clock(self.cycles.load(Relaxed));
        true
    }

    fn write(&mut self, byte: u8) -> bool {
        let mut state = self.state.lock().unwrap();
        if self.addressing {
            self.pointer = byte % 0x13;
            self.addressing = false;
            self.time_written = false;
            state.registers[..7].copy_from_slice(&self.snapshot);
            return true;
        }
        let reg = self.pointer as usize;
        if reg == 0x0f {
            state.registers[reg] = (byte & 0x08) | (state.registers[reg] & byte & 0x83);
        } else {
            state.registers[reg] = byte;
        }
        self.time_written |= reg < 7;
        self.pointer = (self.pointer + 1) % 0x13;
        true
    }

    fn read(&mut self) -> u8 {
        let reg = self.pointer as usize;
        let value = self
            .snapshot
            .get(reg)
            .copied()
            .unwrap_or_else(|| self.state.lock().unwrap().registers[reg]);
        self.pointer = (self.pointer + 1) % 0x13;
        value
    }

    fn stop(&mut self) {
        if self.time_written {
            self.state
                .lock()
                .unwrap()
                .set_clock(self.cycles.load(Relaxed));
            self.time_written = false;
        }
    }
}
