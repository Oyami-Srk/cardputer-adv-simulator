import { createJitHost } from '@esp32sim/jit';
import romUrl from '@cardputer/rom?url';
import wasmUrl from '@cardputer/wasm?url';

let romLoad;
let wasm;
let wasmLoad;
let powered = false;
let paused = false;
let generation = 0;
let lastFrame = 0;
let cardKey;
let deviceCardKey;
let booting = false;
let editingCard = false;
const jit = createJitHost(() => wasm);
const decoder = new TextDecoder();
const dimensions = [[240, 135], [320, 240]];
const previousPixels = [null, null];

async function instantiateWasm() {
  const response = await fetch(wasmUrl);
  if (!response.ok) throw new Error('无法加载 cardputer.wasm（HTTP ' + response.status + '）');
  const mime = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
  if (mime !== 'application/wasm') {
    throw new Error('服务器必须以 application/wasm 提供 cardputer.wasm');
  }
  const { instance } = await WebAssembly.instantiateStreaming(response, { env: jit.imports });
  wasm = instance.exports;
}

function loadWasm() {
  wasmLoad ??= instantiateWasm().catch(error => {
    wasmLoad = undefined;
    throw error;
  });
  return wasmLoad;
}

async function fetchRom() {
  const response = await fetch(romUrl);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

function loadRom() {
  romLoad ??= fetchRom().catch(() => fetchRom()).catch(cause => {
    romLoad = undefined;
    throw new Error('ESP32-S3 ROM 加载失败，请刷新页面后重试', { cause });
  });
  return romLoad;
}

function bytes(length) {
  return new Uint8Array(wasm.memory.buffer, wasm.cardputer_bytes(), length);
}

function withInput(...arrays) {
  const allocations = arrays.map(array => {
    const ptr = wasm.cardputer_alloc(array.byteLength);
    new Uint8Array(wasm.memory.buffer, ptr, array.byteLength).set(array);
    return [ptr, array.byteLength];
  });
  return {
    args: allocations.flat(),
    release: () => allocations.forEach(pair => wasm.cardputer_free(...pair)),
  };
}

async function prepareCard({ key, file, area }) {
  if (key === 'empty' || key === cardKey) return;
  if (file && (!file.size || file.size > 256 * 1024 * 1024 || file.size % 512)) {
    throw new Error('TF 镜像须为完整的 512 字节扇区，且不超过 256 MiB');
  }
  const data = file ? new Uint8Array(await file.arrayBuffer()) : new Uint8Array();
  const input = withInput(data);
  try {
    const error = wasm.cardputer_prepare_tf(Number(area), ...input.args);
    if (error) throw new Error(tfErrors.decode(bytes(error)));
    // Re-creating the same named card later does not rewire a powered-off VM.
    if (deviceCardKey && deviceCardKey !== 'empty') deviceCardKey = undefined;
    cardKey = key;
  } finally {
    input.release();
  }
}

const utf8 = new TextEncoder();
const tfErrors = new TextDecoder();
async function editCard({ selection, operation, path, data }) {
  if (powered || booting || editingCard) {
    postMessage({ type: 'tf-edit', error: '请关闭模拟设备后再管理 TF 卡' });
    return;
  }
  editingCard = true;
  try {
    if (selection.key === 'empty') throw new Error('卡槽内没有 TF 卡');
    await loadWasm();
    await prepareCard(selection);
    if (operation === 'image') {
      const data = bytes(wasm.cardputer_tf()).slice().buffer;
      postMessage({ type: 'tf-edit', data }, [data]);
      return;
    }
    const payload = data instanceof File ? new Uint8Array(await data.arrayBuffer()) : utf8.encode(data);
    const input = withInput(utf8.encode(path), payload);
    try {
      const result = wasm.cardputer_edit_tf(operation, ...input.args);
      if (result < 0) throw new Error(tfErrors.decode(bytes(-result)));
      const data = bytes(result).slice().buffer;
      postMessage({ type: 'tf-edit', data }, [data]);
    } finally {
      input.release();
    }
  } catch (error) {
    postMessage({ type: 'tf-edit', error: error.message });
  } finally {
    editingCard = false;
  }
}

function frame(screen) {
  const ptr = wasm.cardputer_frame(screen);
  if (!ptr) return null;
  const [width, height] = dimensions[screen];
  const pixels = new Uint16Array(wasm.memory.buffer, ptr, width * height);
  const previous = previousPixels[screen];
  if (previous) {
    let i = 0;
    while (i < pixels.length && pixels[i] === previous[i]) i++;
    if (i === pixels.length) return null;
    previous.set(pixels);
  } else {
    previousPixels[screen] = pixels.slice();
  }
  const rgba = new Uint8ClampedArray(pixels.length * 4);
  for (let i = 0; i < pixels.length; i++) {
    const p = pixels[i], j = 4 * i;
    const r = p >>> 11, g = (p >>> 5) & 63, b = p & 31;
    rgba[j] = (r << 3) | (r >>> 2);
    rgba[j + 1] = (g << 2) | (g >>> 4);
    rgba[j + 2] = (b << 3) | (b >>> 2);
    rgba[j + 3] = 255;
  }
  return rgba;
}

function publishNetwork() {
  const length = wasm.cardputer_network();
  if (!length) return;
  const capture = bytes(length).slice().buffer;
  postMessage({ type: 'network', capture }, [capture]);
}

function publish() {
  const serial = decoder.decode(bytes(wasm.cardputer_serial()), { stream: true });
  const panels = [frame(0), frame(1)];
  postMessage(
    { type: 'frame', serial, panels, cycles: wasm.cardputer_cycles() },
    panels.filter(Boolean).map(panel => panel.buffer),
  );
  publishNetwork();
}

function publishSpeaker(speed) {
  const audioLength = wasm.cardputer_speaker();
  if (audioLength) {
    const audio = bytes(audioLength).slice().buffer;
    postMessage({ type: 'speaker', audio, speed }, [audio]);
  }
}

const tickMs = 8;
const radians = Math.PI / 180;
let roll = 0, pitch = 0;
let targetRoll = 0, targetPitch = 0;
let moving = false;

// Use guest time, not the browser event rate, to differentiate the angles.
// Bound each step so fast drags still reach the sensor over successive ticks.
function sampleTilt(settle = false) {
  if (!settle && !moving) return;
  const step = delta => Math.max(-8, Math.min(8, delta));
  const dr = settle ? 0 : step(targetRoll - roll);
  const dp = settle ? 0 : step(targetPitch - pitch);
  roll = settle ? targetRoll : roll + dr;
  pitch = settle ? targetPitch : pitch + dp;
  moving = dr !== 0 || dp !== 0;
  const r = roll * radians, p = pitch * radians;
  const rate = dr * 1000 / tickMs;
  // Inverse of the model's Rz(-roll) Rx(pitch). Sensor axes are X, -Z, Y.
  wasm.cardputer_imu(
    -Math.sin(r), Math.cos(r) * Math.sin(p), Math.cos(r) * Math.cos(p),
    dp * 1000 / tickMs, rate * Math.cos(p), -rate * Math.sin(p),
  );
}

function resetDevice() {
  wasm.cardputer_microphone(0, 0, 0);
  wasm.cardputer_reset();
  sampleTilt(true);
  lastFrame = 0;
  previousPixels.fill(null);
}

function run(id, previousEnd, speed) {
  if (!powered || paused || id !== generation) return;
  const start = performance.now();
  sampleTilt();
  const error = wasm.cardputer_tick(tickMs, Date.now());
  if (error) {
    powered = false;
    const message = decoder.decode(bytes(error));
    publishNetwork();
    postMessage({ type: 'error', message });
    return;
  }
  const end = performance.now();
  // Include timer delays and publishing overhead. Restart the estimate after
  // pause or power-off, so suspended time cannot slow down resumed audio.
  const elapsed = Math.max(1, end - (previousEnd ?? start));
  const ratio = tickMs / elapsed;
  speed = previousEnd === undefined ? Math.min(1, ratio)
    : speed + (ratio - speed) * Math.min(1, elapsed / 55);
  publishSpeaker(Math.max(.05, Math.min(1.05, speed)));
  if (end - lastFrame >= 28) {
    lastFrame = end;
    publish();
  }
  setTimeout(() => run(id, end, speed), Math.max(0, tickMs - (performance.now() - start)));
}

onmessage = async ({ data }) => {
  if (data.type === 'tilt') {
    targetRoll = data.roll;
    targetPitch = data.pitch;
    moving = true;
    return;
  }
  if (data.type === 'tf-edit') {
    await editCard(data);
    return;
  }
  try {
    if (data.type === 'boot') {
      if (editingCard) throw new Error('请等 TF 卡操作完成后再启动');
      powered = false;
      booting = true;
      const id = ++generation;
      try {
        const [maskRom] = await Promise.all([loadRom(), loadWasm()]);
        await prepareCard(data.selection);
        const input = withInput(maskRom, data.flash, data.wifi.ssid, data.wifi.password);
        try {
          const error = wasm.cardputer_boot(
            ...input.args, Number(data.selection.key !== 'empty'),
            Number(data.area), Date.now(),
          );
          if (error) throw new Error(decoder.decode(bytes(error)));
        } finally {
          input.release();
        }
        deviceCardKey = data.selection.key;
      } finally {
        booting = false;
      }
      lastFrame = 0;
      previousPixels.fill(null);
      paused = false;
      powered = true;
      sampleTilt(true);
      if (data.g0) {
        wasm.cardputer_g0(1);
        wasm.cardputer_reset();
      }
      postMessage({ type: 'booted' });
      run(id);
      return;
    }
    if (!wasm) return;
    if (data.type === 'pause' || data.type === 'power') {
      if (data.type === 'pause') {
        paused = data.pause;
        if (!paused) sampleTilt(true);
      } else {
        if (data.on && (editingCard || (deviceCardKey !== 'empty' && deviceCardKey !== cardKey))) {
          throw new Error('TF 卡已更换，请点击「启动」');
        }
        powered = data.on;
        if (powered) resetDevice();
      }
      const id = ++generation;
      if (powered && !paused) run(id);
      else {
        wasm.cardputer_microphone(0, 0, 0);
        publishNetwork();
      }
    } else if (data.type === 'g0') {
      wasm.cardputer_g0(Number(data.pressed));
    } else if (data.type === 'key' && powered) {
      wasm.cardputer_key(data.code, Number(data.pressed));
    } else if (data.type === 'touch' && powered) {
      wasm.cardputer_touch(data.x, data.y, Number(data.pressed));
    } else if (data.type === 'reset' && powered) {
      resetDevice();
    } else if (data.type === 'microphone') {
      if (!data.samples) {
        wasm.cardputer_microphone(0, 0, 0);
      } else if (powered && !paused) {
        const input = withInput(new Uint8Array(data.samples));
        try {
          wasm.cardputer_microphone(...input.args, data.rate);
        } finally {
          input.release();
        }
      }
    } else if (data.type === 'save') {
      const image = deviceCardKey === 'empty' ? new Uint8Array() : bytes(wasm.cardputer_tf()).slice();
      postMessage({ type: 'tf', image }, [image.buffer]);
    }
  } catch (error) {
    powered = false;
    postMessage({ type: 'error', message: error.message });
  }
};
