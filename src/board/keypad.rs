use esp_periph::i2c::I2cDevice;
use std::{cell::RefCell, collections::VecDeque, rc::Rc};

const KEY_EVENT: u8 = 1;
const OVERFLOW: u8 = 8;

#[derive(Default)]
pub struct Keys {
    fifo: VecDeque<u8>,
    status: u8,
    config: u8,
}

impl Keys {
    /// Queue a key event or flag an overflow if the FIFO is full.
    pub fn push(&mut self, code: u8, pressed: bool) {
        if self.fifo.len() == 10 {
            self.status |= OVERFLOW;
        } else {
            self.fifo.push_back(code | if pressed { 0x80 } else { 0 });
            self.status |= KEY_EVENT;
        }
    }

    /// Return whether the active-low keypad interrupt line is idle.
    pub fn irq_high(&self) -> bool {
        // KE_IEN and OVR_FLOW_IEN in CFG correspond to bits 0 and 3 in INT_STAT.
        self.config & self.status == 0
    }
}

pub struct Keypad {
    keys: Rc<RefCell<Keys>>,
    regs: [u8; 0x30],
    pointer: u8,
    addressing: bool,
}

impl Keypad {
    /// Create an I²C keypad backed by the shared key event queue.
    pub fn new(keys: Rc<RefCell<Keys>>) -> Self {
        Self {
            keys,
            regs: [0; 0x30],
            pointer: 0,
            addressing: false,
        }
    }

    fn advance_pointer(&mut self) {
        if self.keys.borrow().config & 0x80 != 0 {
            self.pointer = self.pointer.wrapping_add(1);
        }
    }
}

impl I2cDevice for Keypad {
    fn start(&mut self, read: bool) -> bool {
        self.addressing = !read;
        true
    }

    fn write(&mut self, value: u8) -> bool {
        if self.addressing {
            self.pointer = value;
            self.addressing = false;
            return true;
        }

        match self.pointer {
            1 => self.keys.borrow_mut().config = value,
            2 => {
                let mut keys = self.keys.borrow_mut();
                keys.status &= !value;
                if !keys.fifo.is_empty() {
                    keys.status |= KEY_EVENT;
                }
            }
            register => {
                if let Some(slot) = self.regs.get_mut(usize::from(register)) {
                    *slot = value;
                }
            }
        }
        self.advance_pointer();
        true
    }

    fn read(&mut self) -> u8 {
        let value = {
            let mut keys = self.keys.borrow_mut();
            match self.pointer {
                1 => keys.config,
                2 => keys.status,
                3 => keys.fifo.len() as u8,
                4 => keys.fifo.pop_front().unwrap_or(0),
                register => self.regs.get(usize::from(register)).copied().unwrap_or(0),
            }
        };
        self.advance_pointer();
        value
    }
}
