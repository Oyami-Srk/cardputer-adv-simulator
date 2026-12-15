mod imu;
mod keypad;
mod rtc;
mod sd_spi;

use esp_periph::i2c::{I2cDevice, Reg8Device};
use esp_soc::board::{BoardEdge, BoardModel, SpiPins, VirtualCycle};
use esp_soc::devices::{dcs_panel::DcsPanel, imu_motion::ImuMotion, BMI270_ADDRESS};
use std::cell::RefCell;
use std::rc::Rc;
use std::sync::{
    atomic::{AtomicU64, Ordering::Relaxed},
    Arc, Mutex,
};

use keypad::{Keypad, Keys};
use rtc::{Rtc, RtcState};
pub(crate) use sd_spi::{SdImage, SdSpi};

const WIDTH: usize = 240;
const HEIGHT: usize = 135;
const EXTERNAL_WIDTH: usize = 320;
const EXTERNAL_HEIGHT: usize = 240;

const CARD_CS: u8 = 12;
const KEY_IRQ: u8 = 11;
const TOUCH_CS: u8 = 13;
const TOUCH_IRQ: u8 = 4;
const INTERNAL_I2C: u8 = 1;

fn touch_raw(x: u16, y: u16) -> (u16, u16) {
    (200 + x.min(319) * 11, 200 + y.min(239) * 15)
}

#[derive(Clone, Default)]
pub struct Keyboard(Rc<RefCell<Keys>>);

impl Keyboard {
    /// Queue a key press or release for the onboard keypad.
    pub fn key(&self, code: u8, pressed: bool) {
        if (1..=80).contains(&code) {
            self.0.borrow_mut().push(code, pressed);
        }
    }
}

const KEYPAD_ADDR: u8 = 0x34;

// The software I2C board probe uses open-drain GPIO8/9. Mirror driven lows
// through the external pull-ups and ACK the keypad address on clock nine.
// Register transfers on the hardware controller still go through Keypad.
struct KeypadProbe {
    lines: u8,
    address: Option<u8>,
    bits: u8,
    ack: bool,
    edges: Vec<BoardEdge>,
}

impl Default for KeypadProbe {
    fn default() -> Self {
        Self {
            lines: 3,
            address: None,
            bits: 0,
            ack: false,
            edges: Vec::new(),
        }
    }
}

impl KeypadProbe {
    fn resolved(&self) -> u8 {
        if self.ack {
            self.lines & !1
        } else {
            self.lines
        }
    }

    fn update(&mut self, cycle: VirtualCycle, enabled: u64, output: u64) {
        let lines = ((!enabled | output) >> 8) as u8 & 3;
        if lines == self.lines {
            return;
        }
        let previous = self.resolved();
        // Bit 0 is SDA, bit 1 is SCL. START and STOP change SDA with SCL high.
        if self.lines == 3 && lines == 2 {
            self.address = Some(0);
            self.bits = 0;
        } else if self.lines == 2 && lines == 3 {
            self.address = None;
        } else if self.lines & 2 == 0 && lines & 2 != 0 {
            if let Some(address) = &mut self.address {
                *address = (*address << 1) | (lines & 1);
                self.bits += 1;
            }
        } else if self.lines & 2 != 0 && lines & 2 == 0 {
            self.ack = self.bits == 8 && self.address.take() == Some(KEYPAD_ADDR << 1);
        }
        self.lines = lines;
        let current = self.resolved();
        for bit in 0..2 {
            if (current ^ previous) & (1 << bit) != 0 {
                self.edges.push(BoardEdge {
                    cycle,
                    pin: 8 + bit,
                    level: current & (1 << bit) != 0,
                });
            }
        }
    }
}

const PANEL_ID: [u8; 4] = [0x85, 0x85, 0x52, 0];

// M5GFX can bit-bang the ST7789 ID probe before enabling the SPI peripheral.
// Read the command MSB first, then drive SDA only for the three-wire reply.
#[derive(Default)]
struct PanelProbe {
    selected: bool,
    data: bool,
    command: u8,
    clocks: u8,
    edge: Option<BoardEdge>,
    release: bool,
}

impl PanelProbe {
    fn gpio(&mut self, panel: &Panel, pin: u8, high: bool, cycle: VirtualCycle) {
        if pin == panel.cs || (pin == panel.reset && !high) {
            self.selected = pin == panel.cs && !high;
            self.release |= self.command == 4 && self.clocks >= 9;
            self.edge = None;
            self.command = 0;
            self.clocks = 0;
        } else if pin == panel.mosi {
            self.data = high;
        } else if self.selected && pin == panel.clock && !high {
            self.clocks = self.clocks.saturating_add(1);
            if self.clocks <= 8 && !panel.lcd.dc {
                self.command = (self.command << 1) | u8::from(self.data);
            } else if self.command == 4 && (9..=40).contains(&self.clocks) && panel.lcd.dc {
                // Set up SDA on the falling edge, starting after the dummy clock.
                let bit = usize::from(self.clocks - 9);
                let level = PANEL_ID[bit / 8] & (0x80 >> (bit % 8)) != 0;
                self.edge = Some(BoardEdge {
                    cycle,
                    pin: panel.mosi,
                    level,
                });
            }
        }
    }
}

struct Panel {
    lcd: DcsPanel,
    command: u8,
    cs: u8,
    dc: u8,
    reset: u8,
    clock: u8,
    mosi: u8,
    size: (usize, usize),
    offset: (usize, usize),
    mounted_madctl: Option<u8>,
}

impl Panel {
    fn new(
        [cs, dc, reset, clock, mosi]: [u8; 5],
        size: (usize, usize),
        offset: (usize, usize),
        mounted_madctl: Option<u8>,
    ) -> Self {
        Self {
            lcd: DcsPanel::st7789(),
            command: 0,
            cs,
            dc,
            reset,
            clock,
            mosi,
            size,
            offset,
            mounted_madctl,
        }
    }

    fn selected(&self, pins: SpiPins, sending: bool) -> bool {
        pins.cs & (1 << self.cs) != 0
            && pins.sclk & (1 << self.clock) != 0
            && (!sending || pins.mosi & (1 << self.mosi) != 0)
    }

    fn gpio(&mut self, pin: u8, high: bool) {
        if pin == self.dc {
            self.lcd.dc = high;
        }
        if pin == self.reset && !high {
            self.reset();
        }
    }

    fn reset(&mut self) {
        self.lcd.reset();
        self.command = 0;
    }

    fn transfer(&mut self, tx: &[u8], rx: &mut [u8]) {
        for &byte in tx {
            if !self.lcd.dc {
                self.command = byte;
            }
            self.lcd.byte(byte);
        }
        // M5GFX probes with RDDID and clocks the dummy bit separately.
        let registers: &[u8] = match self.command {
            0x04 => &PANEL_ID,
            0x0b => &[self.lcd.madctl],
            0x0c => &[self.lcd.colmod & 7],
            0xda | 0xdb => &[0x85],
            0xdc => &[0x52],
            _ => &[],
        };
        let count = registers.len().min(rx.len());
        rx[..count].copy_from_slice(&registers[..count]);
    }

    fn frame(&self) -> (u32, u32, Vec<u16>, u64) {
        let (width, height) = self.size;
        let mut pixels = vec![0; width * height];
        let lcd = &self.lcd;
        let scan_order = self.mounted_madctl.unwrap_or(lcd.madctl);
        if lcd.on && !lcd.sleeping {
            for (i, pixel) in pixels.iter_mut().enumerate() {
                let (mut col, mut row) = (i % width + self.offset.0, i / width + self.offset.1);
                if scan_order & 0x20 != 0 {
                    std::mem::swap(&mut col, &mut row);
                }
                if col >= lcd.cols || row >= lcd.rows {
                    continue;
                }
                if scan_order & 0x40 != 0 {
                    col = lcd.cols - 1 - col;
                }
                if scan_order & 0x80 != 0 {
                    row = lcd.rows - 1 - row;
                }
                *pixel = lcd.gram[row * lcd.cols + col];
            }
        }
        (width as u32, height as u32, pixels, lcd.pixels_written)
    }
}

struct Area512 {
    panel: Panel,
    probe_released: bool,
    release_pending: bool,
    rtc: Arc<Mutex<RtcState>>,
    cycles: Arc<AtomicU64>,
    touch: Option<(u16, u16)>,
    touch_edge: Option<BoardEdge>,
}

impl Area512 {
    fn new() -> Self {
        Self {
            panel: Panel::new(
                [5, 6, 3, 40, 14],
                (EXTERNAL_WIDTH, EXTERNAL_HEIGHT),
                (0, 0),
                None,
            ),
            probe_released: false,
            release_pending: false,
            rtc: Arc::default(),
            cycles: Arc::default(),
            touch: None,
            touch_edge: None,
        }
    }

    fn touch_transfer(&mut self, tx: &[u8], rx: &mut [u8]) {
        let value = match (tx.first(), self.touch) {
            (Some(0xd0), Some((x, _))) => x,
            (Some(0x90), Some((_, y))) => y,
            _ => 0,
        };
        rx[0] = 0;
        rx[1..3].copy_from_slice(&(value << 3).to_be_bytes());
    }
}

pub struct CardputerAdv {
    probe: PanelProbe,
    keypad_probe: KeypadProbe,
    panel: Panel,
    area: Option<Area512>,
    keyboard: Keyboard,
    key_irq_high: bool,
    cycle: VirtualCycle,
    sd: Option<SdSpi>,
    motion: Arc<ImuMotion>,
    pub imu: Arc<Mutex<[f64; 6]>>,
}

impl CardputerAdv {
    /// Create a Cardputer ADV with optional TF storage and AREA512 peripherals.
    pub fn new(sd: Option<SdSpi>, extended: bool) -> Self {
        Self {
            probe: PanelProbe::default(),
            keypad_probe: KeypadProbe::default(),
            // The glass covers native columns 52–186 and rows 40–279.
            // Landscape scans those columns backwards, so its page start is 53.
            panel: Panel::new([37, 34, 33, 36, 35], (WIDTH, HEIGHT), (40, 53), Some(0x60)),
            area: extended.then(Area512::new),
            keyboard: Keyboard::default(),
            key_irq_high: true,
            cycle: 0,
            sd,
            motion: Arc::default(),
            imu: Arc::new(Mutex::new([0., 0., 1., 0., 0., 0.])),
        }
    }

    /// Return a handle to the shared keypad event queue.
    pub fn keyboard(&self) -> Keyboard {
        self.keyboard.clone()
    }
}

impl BoardModel for CardputerAdv {
    fn name(&self) -> &'static str {
        if self.area.is_some() {
            "cardputer-adv-area512"
        } else {
            "cardputer-adv"
        }
    }

    fn guest_reset(&mut self, _cycle: VirtualCycle, _cause: u32) {
        self.probe = PanelProbe::default();
        self.keypad_probe = KeypadProbe::default();
        self.panel.reset();
        if let Some(area) = &mut self.area {
            area.panel.reset();
        }
    }

    fn gpio_output_at(
        &mut self,
        cycle: VirtualCycle,
        changes: &[(u8, bool)],
        enabled: u64,
        output: u64,
    ) {
        self.keypad_probe.update(cycle, enabled, output);
        self.gpio_changes(changes);
    }

    fn gpio_changes(&mut self, changes: &[(u8, bool)]) {
        for &(pin, high) in changes {
            self.probe.gpio(&self.panel, pin, high, self.cycle);
            self.panel.gpio(pin, high);
            if let Some(area) = &mut self.area {
                area.panel.gpio(pin, high);
            }
            if pin == CARD_CS && high {
                if let Some(card) = &mut self.sd {
                    card.deselect();
                }
            }
        }
    }

    fn uses_spi_pins(&self) -> bool {
        true
    }

    fn spi_transfer_pins(&mut self, host: u8, pins: SpiPins, tx: &[u8], rx_len: usize) -> Vec<u8> {
        let mut rx = vec![0xff; rx_len];
        if let Some(area) = &mut self.area {
            if host == 2 && area.panel.selected(pins, !tx.is_empty()) {
                if !area.probe_released && !tx.is_empty() {
                    area.probe_released = true;
                    area.release_pending = true;
                }
                area.panel.transfer(tx, &mut rx);
                return rx;
            }
        }
        if self.panel.selected(pins, !tx.is_empty()) {
            self.panel.transfer(tx, &mut rx);
        } else if host == 2 && pins.cs & (1 << CARD_CS) != 0 {
            if let Some(card) = &mut self.sd {
                card.transfer(tx, &mut rx);
            }
        } else if host == 2 && pins.cs & (1 << TOUCH_CS) != 0 && rx_len >= 3 {
            if let Some(area) = &mut self.area {
                area.touch_transfer(tx, &mut rx);
            }
        }
        rx
    }

    fn i2c_devices(&mut self) -> Vec<(u8, u8, Box<dyn I2cDevice>)> {
        let mut devices: Vec<(u8, u8, Box<dyn I2cDevice>)> = vec![
            (
                INTERNAL_I2C,
                KEYPAD_ADDR,
                Box::new(Keypad::new(self.keyboard.0.clone())),
            ),
            (
                INTERNAL_I2C,
                BMI270_ADDRESS,
                Box::new(imu::LiveImu::new(self.motion.clone(), self.imu.clone())),
            ),
            (
                INTERNAL_I2C,
                0x18,
                Box::new(Reg8Device::new("es8311", &[(0xfd, 0x83), (0xfe, 0x11)])),
            ),
        ];
        if let Some(area) = &mut self.area {
            area.probe_released = false;
            area.release_pending = false;
            devices.push((
                INTERNAL_I2C,
                0x68,
                Box::new(Rtc::new(area.rtc.clone(), area.cycles.clone())),
            ));
        }
        devices
    }

    fn advance_to(&mut self, cycle: VirtualCycle) {
        self.cycle = cycle;
        self.motion.cycle.store(cycle, Relaxed);
        if let Some(area) = &self.area {
            area.cycles.store(cycle, Relaxed);
        }
    }

    fn take_edges(&mut self) -> Vec<BoardEdge> {
        let mut edges = std::mem::take(&mut self.keypad_probe.edges);
        if let Some(edge) = self.probe.edge.take() {
            edges.push(edge);
        }
        let high = self.keyboard.0.borrow().irq_high();
        if high != self.key_irq_high {
            self.key_irq_high = high;
            edges.push(BoardEdge {
                cycle: self.cycle,
                pin: KEY_IRQ,
                level: high,
            });
        }
        if let Some(edge) = self.area.as_mut().and_then(|area| area.touch_edge.take()) {
            edges.push(edge);
        }
        edges
    }

    fn input_levels(&self) -> Vec<(u8, bool)> {
        // M5GFX probes the ADV using the I2C pull-ups and low G5/G6.
        let mut levels = vec![
            (5, false),
            (6, false),
            (8, true),
            (9, true),
            (KEY_IRQ, self.keyboard.0.borrow().irq_high()),
        ];
        if let Some(area) = &self.area {
            levels.push((TOUCH_IRQ, area.touch.is_none()));
        }
        levels
    }

    fn released_inputs(&mut self) -> Vec<u8> {
        let mut released = Vec::new();
        if std::mem::take(&mut self.probe.release) {
            released.push(self.panel.mosi);
        }
        if let Some(area) = &mut self.area {
            if std::mem::take(&mut area.release_pending) {
                released.extend([5, 6]);
            }
        }
        released
    }

    fn touch_at(&mut self, cycle: VirtualCycle, x: u16, y: u16, down: bool) {
        if let Some(area) = &mut self.area {
            let was_down = area.touch.is_some();
            area.touch = down.then(|| touch_raw(x, y));
            if was_down != down {
                area.touch_edge = Some(BoardEdge {
                    cycle,
                    pin: TOUCH_IRQ,
                    level: !down,
                });
            }
        }
    }

    fn display(&self) -> Option<(u32, u32, Vec<u16>, u64)> {
        Some(self.panel.frame())
    }

    fn display_version(&self) -> u64 {
        self.panel.lcd.pixels_written
    }

    fn extra_display(&self, index: usize, since: u64) -> Option<(u32, u32, Vec<u16>, u64)> {
        let panel = &self.area.as_ref()?.panel;
        (index == 0 && since != panel.lcd.pixels_written).then(|| panel.frame())
    }
}
