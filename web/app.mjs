import demoUrl from '@cardputer/demo?url';
import { setupWorkspace } from './workspace.mjs';
import { setupSkybox } from './skybox.mjs';
import { downloadTfFile, lockTfEditor, receiveTfEdit, setupTfEditor, tfEditing, tfSelection } from './tf-editor.mjs';
import { activateSpeaker, playSpeaker, setMicrophoneSink, stopSpeaker } from './audio.mjs';
import { addNetworkFrames, clearNetworkFrames } from './network.mjs';

const $ = id => document.getElementById(id);
const worker = new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' });
setupTfEditor(worker);
const contexts = [$('lcd'), $('touch')].map(canvas => canvas.getContext('2d', { alpha: false }));
const pressed = new Map();
const g0Sources = new Set();
let paused = false;
let running = false;
let powered = false;
let resetHeld = false;
let world;
let flat = false;
let activeArea = false;
let bootedArea;
let deviceCardKey;
let lastCycles = 0;
let lastWall = performance.now();
let canceled = false;

setMicrophoneSink((samples, rate) => {
  if (!samples) worker.postMessage({ type: 'microphone' });
  else if (running && powered && !paused) {
    worker.postMessage({ type: 'microphone', samples, rate }, [samples]);
  }
});

function state(message) { $('status').textContent = message; }
const collapse = setupWorkspace(focusDevice);
const quick = $('quick-menu');
const poseButton = $('quick-pose');
const poses = $('pose-menu');
const locked = code => pressed.has('lock-' + code);
function toggleLock(code) {
  setKeys('lock-' + code, [code], !locked(code));
}

function showPoses(open) {
  if (poses.hidden !== open) return;
  poses.hidden = !open;
  poseButton.setAttribute('aria-expanded', open);
  if (!open) return;
  const roll = $('roll').value === '-180' ? '180' : $('roll').value;
  for (const item of poses.children) {
    item.setAttribute('aria-pressed', item.dataset.roll === roll && item.dataset.pitch === $('pitch').value);
  }
  const rect = quick.getBoundingClientRect();
  if (quick.classList.contains('stack')) {
    quick.style.top = Math.max(4, Math.min(rect.top, innerHeight - rect.height - 4)) + 'px';
  } else {
    poses.style.top = Math.min(poseButton.offsetTop, innerHeight - rect.top - poses.offsetHeight - 5) + 'px';
  }
}
function hideQuick() {
  quick.hidden = true;
  showPoses(false);
}
addEventListener('contextmenu', event => {
  event.preventDefault();
  hideQuick();
  const code = world?.keyAt(event);
  if (code != null) {
    toggleLock(code);
    focusDevice();
    return;
  }
  quick.hidden = false;
  quick.style.left = Math.max(4, Math.min(event.clientX, innerWidth - quick.offsetWidth - 4)) + 'px';
  quick.style.top = Math.max(4, Math.min(event.clientY, innerHeight - quick.offsetHeight - 4)) + 'px';
  const rect = quick.getBoundingClientRect();
  const flip = rect.right + rect.width + 4 > innerWidth;
  quick.classList.toggle('flip', flip);
  quick.classList.toggle('stack', flip && rect.left < rect.width + 4);
  $('quick-reset').disabled = $('reset').disabled;
  quick.querySelector('button:enabled').focus({ preventScroll: true });
}, true);
addEventListener('pointerdown', event => {
  if (!quick.contains(event.target)) hideQuick();
}, true);
addEventListener('resize', hideQuick);
addEventListener('blur', hideQuick);
quick.onfocusout = event => {
  if (!quick.contains(event.relatedTarget)) hideQuick();
};
poseButton.onpointerenter = event => {
  if (event.pointerType === 'mouse' && !quick.classList.contains('stack')) showPoses(true);
};
for (const item of [$('quick-reset'), $('quick-g0')]) {
  item.onpointerenter = () => {
    if (poses.contains(document.activeElement)) poseButton.focus();
    showPoses(false);
  };
}
quick.onkeydown = event => {
  if (event.key === 'ArrowRight' && event.target === poseButton) {
    event.preventDefault();
    showPoses(true);
    poses.firstElementChild.focus();
  } else if (!poses.hidden && ['ArrowLeft', 'Escape'].includes(event.key)) {
    event.preventDefault();
    event.stopPropagation();
    poseButton.focus();
    showPoses(false);
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const items = [...event.target.parentElement.querySelectorAll(':scope > button:enabled')];
    const next = items.indexOf(event.target) + (event.key === 'ArrowDown' ? 1 : -1);
    items[(next + items.length) % items.length].focus();
  }
};
quick.onclick = event => {
  const button = event.target.closest('button');
  if (!button) return;
  if (button === poseButton) {
    showPoses(poses.hidden || !quick.classList.contains('stack') || event.detail === 0);
    if (event.detail === 0) poses.firstElementChild.focus();
    return;
  }
  hideQuick();
  if (poses.contains(button)) setPose(button.dataset.roll, button.dataset.pitch);
  else if (button.id === 'quick-reset') $('reset').click();
  else if (button.id === 'quick-g0') $('gpio0').click();
};

const firmwareInput = $('firmware');
const defaultName = $('firmware-name').textContent;
$('choose-firmware').onclick = () => firmwareInput.click();
function showFirmware() {
  const file = firmwareInput.files[0];
  $('firmware-name').textContent = file?.name ?? defaultName;
  $('use-demo').hidden = !file;
}
firmwareInput.onchange = showFirmware;
$('use-demo').onclick = () => {
  firmwareInput.value = '';
  showFirmware();
};

async function loadFirmware(file) {
  if (file) {
    if (!file.name.toLowerCase().endsWith('.bin')) throw new Error('请选择合并固件（.bin）');
    return file.arrayBuffer();
  }
  const response = await fetch(demoUrl);
  if (!response.ok) throw new Error(`默认固件加载失败（HTTP ${response.status}）`);
  return response.arrayBuffer();
}

const wifiEnabled = $('virtual-wifi');
wifiEnabled.onchange = () => { $('wifi-settings').hidden = !wifiEnabled.checked; };
wifiEnabled.onchange();

function wifiSettings() {
  if (!wifiEnabled.checked) return { ssid: new Uint8Array(), password: new Uint8Array() };
  const utf8 = new TextEncoder();
  const ssid = utf8.encode($('wifi-ssid').value);
  const password = utf8.encode($('wifi-password').value);
  if (!ssid.length || ssid.length > 32) throw new Error('Wi-Fi 名称需为 1–32 字节');
  if (password.length < 8 || password.length > 63) throw new Error('Wi-Fi 密码需为 8–63 字节');
  return { ssid, password };
}

async function boot() {
  if (tfEditing()) {
    state('请等 TF 卡操作完成后再启动');
    return;
  }
  canceled = false;
  releaseKeys();
  $('boot').disabled = true;
  $('area').disabled = true;
  $('pause').disabled = true;
  $('reset').disabled = true;
  $('save').disabled = true;
  $('power-switch').disabled = true;
  state('正在加载');
  try {
    const area = $('area').checked;
    const wifi = wifiSettings();
    const selection = tfSelection();
    activateSpeaker();
    lockTfEditor(true);
    const flash = new Uint8Array(await loadFirmware(firmwareInput.files[0]));
    if (canceled) return;
    paused = false;
    running = false;
    powered = false;
    deviceCardKey = selection.key;
    bootedArea = area;
    stopSpeaker();
    showExternal(area);
    clearPanels();
    $('console').textContent = '';
    lastCycles = 0;
    lastWall = performance.now();
    worker.postMessage(
      { type: 'boot', flash, selection, area, wifi, g0: g0Sources.size > 0 },
      [flash.buffer],
    );
  } catch (error) {
    $('boot').disabled = false;
    $('area').disabled = powered;
    $('power-switch').disabled = false;
    $('pause').disabled = $('reset').disabled = !powered;
    $('save').disabled = !running || deviceCardKey === 'empty';
    lockTfEditor(powered);
    state(error.message);
  }
}

function stopOnError(message) {
  stopSpeaker();
  running = powered = false;
  $('boot').disabled = $('power-switch').disabled = false;
  $('pause').disabled = $('reset').disabled = $('save').disabled = true;
  releaseKeys();
  lockTfEditor(false);
  state(message);
}

worker.onmessage = ({ data }) => {
  if (data.type === 'booted') {
    clearNetworkFrames();
    running = powered = true;
    $('pause').textContent = '暂停';
    $('boot').disabled = $('pause').disabled = $('reset').disabled = $('power-switch').disabled = false;
    $('save').disabled = deviceCardKey === 'empty';
    state('WASM 正在运行');
    collapse();
    updateControls();
    focusDevice();
    worker.postMessage({ type: 'g0', pressed: g0Sources.size > 0 });
  } else if (data.type === 'error') {
    stopOnError(data.message);
  } else if (data.type === 'frame') {
    const updated = [];
    data.panels.forEach((pixels, index) => {
      const ctx = contexts[index];
      if (pixels && powered) {
        ctx.putImageData(new ImageData(pixels, ctx.canvas.width, ctx.canvas.height), 0, 0);
        updated.push(index);
      }
    });
    world?.frame(updated);
    if (data.serial) {
      const consoleBox = $('console');
      consoleBox.textContent = (consoleBox.textContent + data.serial).slice(-48000);
      consoleBox.scrollTop = consoleBox.scrollHeight;
    }
    const now = performance.now();
    if (running && powered && !paused && now - lastWall >= 500) {
      const factor = (data.cycles - lastCycles) / (240000 * (now - lastWall));
      state(`WASM · ${Math.max(0, factor).toFixed(2)}×`);
      lastWall = now;
      lastCycles = data.cycles;
    }
  } else if (data.type === 'speaker') {
    if (powered && !paused) playSpeaker(data.audio, data.speed);
  } else if (data.type === 'network') {
    addNetworkFrames(data.capture);
  } else if (data.type === 'tf-edit') {
    receiveTfEdit(data);
  } else if (data.type === 'tf') {
    try {
      if (!data.image.length) throw new Error('卡槽内没有 TF 卡');
      downloadTfFile(data.image, 'cardputer-tf.img');
    } catch (error) {
      state(error.message);
    } finally {
      $('save').disabled = false;
    }
  }
};
worker.onerror = event => {
  canceled = true;
  receiveTfEdit({ error: event.message || 'Worker 通信失败' });
  stopOnError(event.message || 'WASM Worker 启动失败');
};

const keys = {
  Backquote: 1, Escape: 1, Tab: 2, AltLeft: 3, ControlLeft: 4, ControlRight: 4,
  Digit1: 5, KeyQ: 6, ShiftLeft: 7, ShiftRight: 7,
  Digit2: 11, KeyW: 12, KeyA: 13, AltRight: 14, Digit3: 15, KeyE: 16, KeyS: 17, KeyZ: 18,
  Digit4: 21, KeyR: 22, KeyD: 23, KeyX: 24, Digit5: 25, KeyT: 26, KeyF: 27, KeyC: 28,
  Digit6: 31, KeyY: 32, KeyG: 33, KeyV: 34, Digit7: 35, KeyU: 36, KeyH: 37, KeyB: 38,
  Digit8: 41, KeyI: 42, KeyJ: 43, KeyN: 44, Digit9: 45, KeyO: 46, KeyK: 47, KeyM: 48,
  Digit0: 51, KeyP: 52, KeyL: 53, Comma: 54, Minus: 55, BracketLeft: 56, Semicolon: 57, Period: 58,
  Equal: 61, BracketRight: 62, Quote: 63, Slash: 64, Backspace: 65, Backslash: 66, Enter: 67, Space: 68,
};
const arrows = { ArrowUp: 57, ArrowDown: 58, ArrowLeft: 54, ArrowRight: 64 };
const logicalKeys = {
  Control: 'ControlLeft', Alt: 'AltLeft', AltGraph: 'AltRight', Shift: 'ShiftLeft', ' ': 'Space',
  '`': 'Backquote', '~': 'Backquote', '-': 'Minus', '_': 'Minus', '=': 'Equal', '+': 'Equal',
  '[': 'BracketLeft', '{': 'BracketLeft', ']': 'BracketRight', '}': 'BracketRight',
  '\\': 'Backslash', '|': 'Backslash', ';': 'Semicolon', ':': 'Semicolon', "'": 'Quote', '"': 'Quote',
  ',': 'Comma', '<': 'Comma', '.': 'Period', '>': 'Period', '/': 'Slash', '?': 'Slash',
};
const activeCodes = () => new Set([...pressed.values()].flat());
// Shift can start a tilt gesture. Resolve it before sending a chord or a tap.
let pendingShift;
const key = (code, down) => worker.postMessage({ type: 'key', code, pressed: down });
function updateControls(codes = activeCodes()) {
  $('area').disabled = powered || $('boot').disabled;
  world?.controls(codes, powered, resetHeld, g0Sources.size > 0);
  $('power-switch').setAttribute('aria-pressed', powered);
  $('power-switch').textContent = powered ? '电源 · 开' : '电源 · 关';
  $('gpio0').setAttribute('aria-pressed', g0Sources.size > 0);
  const latched = g0Sources.has('latched');
  $('gpio0').textContent = latched ? '抬起 G0' : '按下 G0';
  $('quick-g0').setAttribute('aria-pressed', latched);
  $('quick-g0').querySelector('span').textContent = $('gpio0').textContent;
}
function releaseKeys() {
  pendingShift = undefined;
  if (powered) activeCodes().forEach(code => key(code, false));
  pressed.clear();
  updateControls();
}
function setKeys(source, codes, down) {
  const before = activeCodes();
  if (down) pressed.set(source, codes);
  else pressed.delete(source);
  const after = activeCodes();
  if (powered) {
    before.forEach(code => { if (!after.has(code)) key(code, false); });
    after.forEach(code => { if (!before.has(code)) key(code, true); });
  }
  updateControls(after);
}
function setG0(source, down) {
  const wasHeld = g0Sources.size > 0;
  if (down) g0Sources.add(source);
  else g0Sources.delete(source);
  const held = g0Sources.size > 0;
  if (running && held !== wasHeld) worker.postMessage({ type: 'g0', pressed: held });
  updateControls();
}
function clearPanels() {
  for (const ctx of contexts) {
    ctx.fillStyle = '#080c11';
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  }
  world?.frame([0, 1]);
}
function sendTouch(x, y, down) {
  if (powered && activeArea) worker.postMessage({ type: 'touch', x, y, pressed: down });
}
function reset(down) {
  resetHeld = down;
  if (down && powered) {
    releaseKeys();
    sendTouch(0, 0, false);
    clearPanels();
    stopSpeaker();
    worker.postMessage({ type: 'reset' });
  }
  updateControls();
}
function togglePower() {
  if ($('power-switch').disabled) return;
  if (!running) return boot();
  if (!powered && activeArea !== bootedArea) {
    state('双屏配置已更改，请点击「启动」');
    return;
  }
  if (!powered && (tfEditing() || tfSelection().key !== deviceCardKey)) {
    state(tfEditing() ? '请等 TF 卡操作完成' : 'TF 卡已更换，请点击「启动」');
    return;
  }
  releaseKeys();
  sendTouch(0, 0, false);
  powered = !powered;
  if (!powered) clearPanels();
  $('pause').disabled = $('reset').disabled = !powered;
  state(powered ? (paused ? '已暂停' : 'WASM 正在运行') : '电源已关闭');
  lastWall = performance.now();
  stopSpeaker();
  worker.postMessage({ type: 'power', on: powered });
  lockTfEditor(powered);
  updateControls();
}
function keyboardCode(event) {
  const { code, key: value } = event;
  if (code === 'F10' || code === 'F12' || Object.hasOwn(keys, code) || Object.hasOwn(arrows, code)) return code;
  if (/^[a-z]$/i.test(value)) return `Key${value.toUpperCase()}`;
  if (/^[0-9]$/.test(value)) return `Digit${value}`;
  const shiftedDigit = ')!@#$%^&*('.indexOf(value);
  if (value.length === 1 && shiftedDigit >= 0) return `Digit${shiftedDigit}`;
  return logicalKeys[value] ?? value;
}
function keyboard(event, down) {
  const code = keyboardCode(event);
  if (down && !quick.hidden && code === 'Escape') {
    event.preventDefault();
    hideQuick();
    focusDevice();
    return;
  }
  if (code === 'F10' || code === 'F12') {
    event.preventDefault();
    if (!event.repeat) {
      if (code === 'F10') setG0('keyboard', down);
      else reset(down);
    }
    return;
  }
  if (down && (event.target.isContentEditable
    || event.target.matches?.('input, textarea, select, pre, button')
    || event.target.closest?.('#sidebar, .window'))) return;
  const codes = Object.hasOwn(arrows, code) ? [3, arrows[code]]
    : Object.hasOwn(keys, code) ? [keys[code]] : null;
  if (!codes) return;
  event.preventDefault();
  const source = event.code && event.code !== 'Unidentified' ? event.code : code;
  if (event.repeat) return;
  if (down && !flat && code === 'ShiftLeft') {
    pendingShift = source;
    return;
  }
  if (pendingShift && (down || pendingShift === source)) {
    setKeys(pendingShift, [keys.ShiftLeft], true);
    pendingShift = undefined;
  }
  setKeys(source, codes, down);
}
addEventListener('keydown', event => keyboard(event, true));
addEventListener('keyup', event => keyboard(event, false));
addEventListener('blur', () => {
  releaseKeys();
  for (const source of [...g0Sources]) if (source !== 'latched') setG0(source, false);
  reset(false);
  sendTouch(0, 0, false);
});
$('screens').addEventListener('pointerdown', () => $('screens').focus());

const touch = $('touch');
let touching = null;
function pointer(event, down) {
  const rect = touch.getBoundingClientRect();
  const x = Math.max(0, Math.min(319, Math.floor((event.clientX - rect.left) * 320 / rect.width)));
  const y = Math.max(0, Math.min(239, Math.floor((event.clientY - rect.top) * 240 / rect.height)));
  sendTouch(x, y, down);
}
touch.addEventListener('pointerdown', event => {
  if (event.button !== 0 || !powered || touching !== null) return;
  touching = event.pointerId;
  touch.setPointerCapture(touching);
  pointer(event, true);
});
touch.addEventListener('pointermove', event => { if (event.pointerId === touching) pointer(event, true); });
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  touch.addEventListener(type, event => {
    if (event.pointerId !== touching) return;
    touching = null;
    pointer(event, false);
  });
}

$('boot').onclick = boot;
$('pause').onclick = () => {
  paused = !paused;
  if (paused) stopSpeaker();
  $('pause').textContent = paused ? '继续' : '暂停';
  state(paused ? '已暂停' : 'WASM 正在运行');
  lastWall = performance.now();
  worker.postMessage({ type: 'pause', pause: paused });
  focusDevice();
};
$('reset').onclick = () => {
  reset(true);
  setTimeout(() => reset(false), 100);
  focusDevice();
};
$('save').onclick = () => {
  if (tfEditing() || tfSelection().key !== deviceCardKey) {
    state('请在「TF 卡文件」中导出所选镜像');
    return;
  }
  $('save').disabled = true;
  worker.postMessage({ type: 'save' });
};
$('clear').onclick = () => { $('console').textContent = ''; };

function focusDevice() {
  $(flat ? 'screens' : 'world').focus({ preventScroll: true });
}
function showExternal(visible) {
  activeArea = visible;
  $('external').hidden = !visible;
  $('hinge-control').hidden = !visible || flat;
  world?.external(visible);
}
function setFlat(enabled) {
  flat = enabled;
  $('world').hidden = flat;
  $('appearance').hidden = flat;
  $('screens').hidden = !flat;
  $('gestures').hidden = flat;
  $('lock-hint').hidden = flat;
  $('center').hidden = flat;
  $('flat-view').setAttribute('aria-pressed', String(flat));
  $('flat-view').querySelector('span').textContent = flat ? '返回 3D 模式' : '平面模式';
  showExternal(activeArea);
  if (!flat) world?.resize();
}
$('flat-view').onclick = () => {
  setFlat(!flat);
  collapse();
  focusDevice();
};
$('center').onclick = () => {
  world?.center();
  focusDevice();
};
$('area').onchange = () => showExternal($('area').checked);

function updateTilt() {
  const roll = $('roll').valueAsNumber;
  const pitch = $('pitch').valueAsNumber;
  $('roll-value').value = roll + '°';
  $('pitch-value').value = pitch + '°';
  world?.tilt(roll, pitch);
  worker.postMessage({ type: 'tilt', roll, pitch });
}
$('roll').oninput = $('pitch').oninput = updateTilt;
function setPose(roll, pitch) {
  $('roll').value = roll;
  $('pitch').value = pitch;
  updateTilt();
  focusDevice();
}
$('level').onclick = () => setPose(0, 0);

function setAngle() {
  const degrees = Number($('hinge').value);
  $('angle').textContent = `${degrees}°`;
  world?.angle(degrees);
}
$('hinge').oninput = setAngle;
$('hinge').onpointerup = focusDevice;
$('power-switch').onclick = () => { togglePower(); focusDevice(); };
$('gpio0').onclick = () => { setG0('latched', !g0Sources.has('latched')); focusDevice(); };

clearPanels();
updateControls();
async function loadWorld() {
  try {
    const { createWorld } = await import('./world.mjs');
    world = await createWorld($('world'), contexts.map(ctx => ctx.canvas), {
      key: (id, code, down) => setKeys(id, [code], down),
      locked, toggleLock,
      tiltShortcut: () => Boolean(pendingShift),
      tiltMode: () => $('tilt-mode').checked,
      beginTilt() {
        pendingShift = undefined;
        const roll = $('roll').valueAsNumber, pitch = $('pitch').valueAsNumber;
        return (dx, dy) => {
          $('roll').value = roll + dx * .6;
          $('pitch').value = pitch + dy * .6;
          updateTilt();
        };
      },
      g0: setG0, reset, power: togglePower, touch: sendTouch,
    });
    $('stage-status').hidden = true;
    setupSkybox(world.setPanorama);
    setFlat(flat);
    setAngle();
    updateTilt();
    world.frame([0, 1]);
    updateControls();
  } catch (error) {
    console.error(error);
    setFlat(true);
    $('flat-view').disabled = true;
    $('flat-view').querySelector('span').textContent = '3D 加载失败，已切换平面模式';
  }
}
loadWorld();

showExternal($('area').checked);
state('准备就绪');
