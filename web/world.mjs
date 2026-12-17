import { t } from './i18n.mjs';
import { createStudy } from './study.mjs';
import * as T from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { keyboardStrip } from './device-art.mjs';
import { roundedGeometry, solid, detailEnclosure } from './device-detail.mjs';
import { cadPart, loadPrints, stampLabel } from './device-prints.mjs';

const matrix = [
  [1,5,11,15,21,25,31,35,41,45,51,55,61,65],
  [2,6,12,16,22,26,32,36,42,46,52,56,62,66],
  [3,7,13,17,23,27,33,37,43,47,53,57,63,67],
  [4,8,14,18,24,28,34,38,44,48,54,58,64,68],
];

async function loadModel(url) {
  const { scene } = await new GLTFLoader().loadAsync(url.href);
  // Photo projection and procedural details use millimetres in assembly space.
  scene.scale.setScalar(1000);
  scene.updateMatrixWorld();
  return scene;
}

function printTexture(width, height, draw) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  draw(canvas.getContext('2d'));
  const texture = new T.CanvasTexture(canvas);
  texture.colorSpace = T.SRGBColorSpace;
  texture.anisotropy = 12;
  return texture;
}

function printPlane(width, height, texture) {
  return new T.Mesh(
    new T.PlaneGeometry(width, height),
    new T.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false }),
  );
}

function casingMaterial(color, roughness = 0.68, metalness = 0.05) {
  return new T.MeshStandardMaterial({ color, roughness, metalness });
}

export async function createWorld(host, panels, input) {
  const [body, expansion, prints] = await Promise.all([
    loadModel(new URL('./assets/models/cardputer-adv.glb', import.meta.url)),
    loadModel(new URL('./assets/models/area512.glb', import.meta.url)),
    loadPrints(),
  ]);
  const renderer = new T.WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'high-performance' });
  renderer.setClearColor(0x10191f, 0);
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
  host.prepend(renderer.domElement);

  const scene = new T.Scene();
  const device = new T.Group();
  const addon = new T.Group();
  const hinge = new T.Group();
  const lid = new T.Group();
  expansion.getObjectByName('hinge').getWorldPosition(hinge.position);
  lid.position.copy(hinge.position).negate();
  scene.add(device);
  device.add(addon);
  addon.add(hinge);
  hinge.add(lid);

  const cream = casingMaterial(0xd5d5d4);
  const graphite = casingMaterial(0x565657);
  const printed = casingMaterial(0x333941, .53);
  const steel = casingMaterial(0x80909a, .43, .35);
  const bezel = casingMaterial(0x171b20, .42);
  const keyMaterial = casingMaterial(0x202122, .59);
  const parts = {};
  function addParts(model, parent, surfaces) {
    for (const [name, surface] of Object.entries(surfaces)) {
      const mesh = model.getObjectByName(name);
      if (!mesh?.isMesh) throw new Error(`Missing mesh: ${name}`);
      const geometry = mesh.geometry.applyMatrix4(mesh.matrixWorld);
      parts[name] = cadPart(name, geometry, surface, prints);
      parent.add(parts[name]);
    }
  }
  addParts(body, device, { top: cream, bottom: graphite, topRight: bezel, topLeft: bezel });
  addParts(expansion, addon, {
    mount: printed, connector: bezel, hingeLeft: printed, hingeRight: printed, hingeBrace: printed,
  });
  addParts(expansion, lid, {
    lid: printed, lidLeft: printed, lidRight: printed,
    pcb: casingMaterial(0x27494b), frame: steel, lcd: bezel,
    lcdLead: steel, lcdCable: casingMaterial(0xbb843e),
  });

  const handles = [];
  function handle(mesh, action, code, rest, travel) {
    mesh.userData.action = action;
    mesh.userData.code = code;
    handles.push(mesh);
    return { mesh, rest, travel, depth: 0 };
  }
  // The larger hit surface makes the small molded keys easy to click.
  const hitMaterial = new T.MeshBasicMaterial({ visible: false });
  const keyHit = new T.BoxGeometry(5.55, 1.15, 5.6);
  const animatedKeys = [];
  const capGeometry = roundedGeometry(4.33, 2.86, 1.36, .96, .21);
  const caps = new T.InstancedMesh(capGeometry, keyMaterial, matrix.flat().length);
  const normalCap = new T.Color(0xffffff);
  const lockedCap = new T.Color(48, 15, 3);
  caps.instanceMatrix.setUsage(T.DynamicDrawUsage);
  device.add(caps);
  const capTransform = new T.Matrix4().makeRotationX(-Math.PI / 2);
  matrix.forEach((row, r) => row.forEach((code, c) => {
    const x = (c - 6.5) * 5.8;
    const z = r * 7.5;
    const index = animatedKeys.length;
    caps.setMatrixAt(index, capTransform.setPosition(x, 7.40, z));
    caps.setColorAt(index, normalCap);
    const hit = new T.Mesh(keyHit, hitMaterial);
    hit.position.set(x, 7.8, z - .65);
    device.add(hit);
    handle(hit, 'key', code);
    animatedKeys.push({ index, x, z, code, depth: 0, locked: false });
  }));

  for (let row = 0; row < matrix.length; row++) {
    const strip = printPlane(81.2, 3.40, printTexture(2800, 128, ctx => keyboardStrip(ctx, row)));
    strip.rotation.x = -Math.PI / 2;
    strip.position.set(0, 6.824, row * 7.5 - 3.40);
    device.add(strip);
  }
  stampLabel(device, prints.front);

  function screen(canvas, width, height, parent) {
    const texture = new T.CanvasTexture(canvas);
    texture.colorSpace = T.SRGBColorSpace;
    texture.minFilter = T.LinearFilter;
    texture.magFilter = T.NearestFilter;
    texture.generateMipmaps = false;
    const panel = new T.Mesh(new T.PlaneGeometry(width, height), new T.MeshBasicMaterial({ map: texture }));
    parent.add(panel);
    return panel;
  }
  const main = screen(panels[0], 25.25, 14.2, device);
  main.position.set(-8.82, 10.49, -16.8);
  main.rotation.x = -Math.PI / 2;

  const external = screen(panels[1], 57.6, 43.2, lid);
  external.position.set(-3.2, 33.30, -50.71);
  external.rotation.x = -Math.PI / 6;
  const textures = [main.material.map, external.material.map];
  handle(external, 'touch');
  detailEnclosure(device, lid, external.position, cream, graphite, bezel);

  // The moving actuator rides in the opening in the official case geometry.
  const power = new T.Mesh(new T.CylinderGeometry(1.23, 1.23, 1.35, 18), graphite);
  power.rotation.x = Math.PI / 2;
  power.position.set(9.9, 3.5, -27.25);
  device.add(power);
  const switchHit = new T.Mesh(new T.BoxGeometry(6.2, 4, 3), hitMaterial);
  switchHit.position.set(9, 3.5, -27.1);
  device.add(switchHit);
  handle(switchHit, 'power');
  const rearButtons = new Map();
  for (const [name, x] of [['g0',20],['reset',-27]]) {
    const button = solid(device, 4.85, 6.3, 2.1, 1.47, cream, [x, 3.45, -26.65], [0, Math.PI, 0], .24);
    rearButtons.set(name, handle(button, name, null, -26.65, .80));
  }

  const sky = new T.HemisphereLight(0xf5f6f0, 0xd3d4d6, 1.34);
  const keyLight = new T.DirectionalLight(0xfff4e4, 2.05);
  const rimLight = new T.DirectionalLight(0xe0edfa, 1.22);
  const floorLight = new T.DirectionalLight(0xf6f7fa, 1.58);
  keyLight.position.set(-96, 188, -68);
  rimLight.position.set(92, 90, 115);
  floorLight.position.set(25, -140, 36);
  scene.add(sky, keyLight, rimLight, floorLight);

  const camera = new T.PerspectiveCamera(35, 1, 1, 7500);
  const target = new T.Vector3();
  const orbit = new T.Spherical();
  const home = new T.Vector3(30, 101, 75);
  const study = createStudy(scene, renderer, keyLight, device, invalidate);
  const ray = new T.Raycaster();
  const pointer = new T.Vector2();
  const panOffset = new T.Vector3();
  const held = new Map();
  let pressed = new Set();
  let powered = true;
  let resetHeld = false;
  let g0Held = false;
  let framePending = false;

  function draw() {
    framePending = false;
    if (host.hidden) return;
    camera.position.setFromSpherical(orbit).add(target);
    camera.lookAt(target);
    camera.updateMatrixWorld();
    study.update(camera);
    let animating = false;
    function move(prior, next) {
      if (Math.abs(prior - next) < .025) return next;
      animating = true;
      return T.MathUtils.lerp(prior, next, .48);
    }
    for (const key of animatedKeys) {
      const locked = input.locked(key.code);
      if (locked !== key.locked) {
        caps.setColorAt(key.index, locked ? lockedCap : normalCap);
        caps.instanceColor.needsUpdate = true;
        key.locked = locked;
      }
      const depth = move(key.depth, pressed.has(key.code) ? .73 : 0);
      if (key.depth === depth) continue;
      key.depth = depth;
      caps.setMatrixAt(key.index, capTransform.setPosition(key.x, 7.40 - depth, key.z));
      caps.instanceMatrix.needsUpdate = true;
    }
    power.position.x = move(power.position.x, powered ? 7.8 : 10.4);
    for (const [name, button] of rearButtons) {
      button.depth = move(button.depth, (name === 'reset' ? resetHeld : g0Held) ? button.travel : 0);
      button.mesh.position.z = button.rest + button.depth;
    }
    renderer.render(scene, camera);
    if (animating) invalidate();
  }

  function invalidate() {
    if (framePending || host.hidden) return;
    framePending = true;
    requestAnimationFrame(draw);
  }

  let zoom = 1;
  function resize() {
    const { clientWidth: width, clientHeight: height } = host;
    if (!width || !height) return;
    camera.aspect = width / height;
    fit();
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
    invalidate();
  }
  new ResizeObserver(resize).observe(host);

  function fit() {
    const aspect = host.clientWidth / host.clientHeight || 1;
    const portrait = Math.max(1, (addon.visible ? .86 : 1.08) / aspect);
    orbit.radius = (addon.visible ? 211 : 161) * portrait * zoom;
  }

  function center() {
    zoom = 1;
    const duo = addon.visible;
    target.set(0, device.position.y + (duo ? 16 : 2), duo ? -12 : 3);
    orbit.setFromVector3(duo ? new T.Vector3(29, 95, 151) : home);
    fit();
    invalidate();
  }

  function intersections(event, objects) {
    const bounds = renderer.domElement.getBoundingClientRect();
    pointer.set(2 * (event.clientX - bounds.left) / bounds.width - 1,
      1 - 2 * (event.clientY - bounds.top) / bounds.height);
    ray.setFromCamera(pointer, camera);
    return ray.intersectObjects(objects, false);
  }

  function pick(event) {
    const available = addon.visible ? handles : handles.filter(mesh => mesh !== external);
    const hit = intersections(event, available)[0];
    if (!hit) return null;
    // Prevent a control behind an opaque part from receiving a click through the model.
    const solids = [parts.top, parts.bottom, parts.topRight, parts.topLeft,
      ...(addon.visible ? [parts.lid, parts.mount, parts.hingeLeft, parts.hingeRight] : [])];
    const obstruction = ray.intersectObjects(solids, false)[0];
    return obstruction && obstruction.distance + .85 < hit.distance ? null : hit;
  }

  function sendTouch(hit, down) {
    const uv = hit?.uv;
    input.touch(
      uv ? T.MathUtils.clamp(Math.floor(uv.x * 320), 0, 319) : 0,
      uv ? T.MathUtils.clamp(Math.floor((1 - uv.y) * 240), 0, 239) : 0,
      down && Boolean(uv),
    );
  }
  const canvas = renderer.domElement;
  for (const type of ['mousedown', 'auxclick']) {
    canvas.addEventListener(type, event => {
      if (event.button === 1) event.preventDefault();
    });
  }
  canvas.addEventListener('pointerdown', event => {
    const pan = event.button === 1;
    if (!pan && event.button !== 0) return;
    if (pan) event.preventDefault();
    host.focus({ preventScroll: true });
    const hit = pan ? null : pick(event);
    const code = hit?.object.userData.code;
    if (hit?.object.userData.action === 'key' && input.locked(code)) {
      input.toggleLock(code);
      return;
    }
    const tilt = !pan && (input.tiltShortcut() || (!hit && input.tiltMode()));
    const action = pan ? 'pan' : tilt ? 'tilt' : hit?.object.userData.action ?? 'orbit';
    if (action === 'touch' && [...held.values()].some(pointer => pointer.action === 'touch')) return;
    const pointerId = event.pointerId;
    const record = { action, code, x: event.clientX, y: event.clientY };
    if (tilt) record.tilt = input.beginTilt();
    held.set(pointerId, record);
    canvas.setPointerCapture(pointerId);
    if (action === 'key') input.key(pointerId, record.code, true);
    if (action === 'g0') input.g0(pointerId, true);
    if (action === 'reset') input.reset(true);
    if (action === 'power') input.power();
    if (action === 'touch') sendTouch(hit, true);
    canvas.style.cursor = pan ? 'move' : tilt || action === 'orbit' ? 'grabbing' : 'pointer';
  });
  canvas.addEventListener('pointermove', event => {
    const record = held.get(event.pointerId);
    if (record?.action === 'pan' || record?.action === 'orbit' || record?.action === 'tilt') {
      const dx = event.clientX - record.x;
      const dy = event.clientY - record.y;
      if (record.action === 'tilt') {
        record.tilt(dx, dy);
        return;
      } else if (record.action === 'pan') {
        // World units per CSS pixel at the orbit target, in camera space.
        const scale = 2 * orbit.radius * Math.tan(T.MathUtils.degToRad(camera.fov / 2)) / canvas.clientHeight;
        target.add(panOffset.set(-dx * scale, dy * scale, 0).applyQuaternion(camera.quaternion));
      } else {
        orbit.theta -= dx * .008;
        orbit.phi = T.MathUtils.clamp(orbit.phi - dy * .008, .001, Math.PI - .001);
      }
      record.x = event.clientX;
      record.y = event.clientY;
      invalidate();
    } else if (record?.action === 'touch') {
      sendTouch(intersections(event, [external])[0], true);
    } else if (!record && event.pointerType === 'mouse') {
      const hit = pick(event);
      const action = hit?.object.userData.action;
      canvas.style.cursor = action ? 'pointer' : 'grab';
      const label = { power: 'power', reset: 'reset', g0: 'g0Key', touch: 'touchInput' }[action];
      canvas.title = label ? t(label) : '';
    }
  });
  function release(event) {
    const record = held.get(event.pointerId);
    if (!record) return;
    held.delete(event.pointerId);
    if (record.action === 'key') input.key(event.pointerId, record.code, false);
    if (record.action === 'g0') input.g0(event.pointerId, false);
    if (record.action === 'reset') input.reset(false);
    if (record.action === 'touch') sendTouch(intersections(event, [external])[0], false);
    canvas.style.cursor = 'grab';
  }
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(type, release);
  canvas.addEventListener('wheel', event => {
    event.preventDefault();
    zoom = T.MathUtils.clamp(zoom * Math.exp(event.deltaY * .0012), addon.visible ? .34 : .45, 2.4);
    fit();
    invalidate();
  }, { passive: false });

  study.rest();
  center();
  return {
    center,
    resize,
    setPanorama: study.setPanorama,
    keyAt(event) {
      if (event.target !== canvas || host.hidden) return;
      const hit = pick(event);
      if (hit?.object.userData.action === 'key') return hit.object.userData.code;
    },
    tilt(roll, pitch) {
      device.rotation.set(T.MathUtils.degToRad(pitch), 0, -T.MathUtils.degToRad(roll), 'ZXY');
      target.y += study.rest();
      invalidate();
    },
    angle(degrees) {
      hinge.rotation.x = T.MathUtils.degToRad(120 - T.MathUtils.clamp(degrees, 0, 120));
      target.y += study.rest();
      invalidate();
    },
    external(visible) {
      if (addon.visible === visible) return;
      addon.visible = visible;
      study.rest();
      center();
    },
    frame(indices) {
      indices.forEach(index => { textures[index].needsUpdate = true; });
      if (indices.length) invalidate();
    },
    controls(keys, on, reset, g0) {
      pressed = keys;
      powered = on;
      resetHeld = reset;
      g0Held = g0;
      invalidate();
    },
  };
}
