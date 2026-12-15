import * as T from 'three';
import { solid } from './device-detail.mjs';

// Dimensions are in millimetres, in the same world space as the CAD model.
const deskY = -9;
const finish = (color, roughness = .76, metalness = 0) =>
  new T.MeshStandardMaterial({ color, roughness, metalness });

function mesh(parent, geometry, material, x, y, z) {
  const object = new T.Mesh(geometry, material);
  object.position.set(x, y, z);
  parent.add(object);
  return object;
}

// Wall coordinates stay relative to the capture point when the camera moves.
function createRoom(scene, invalidate) {
  scene.background = new T.Color(0xb9ada1);
  scene.environmentIntensity = .38;
  const walls = new T.ShaderMaterial({
    side: T.BackSide,
    uniforms: { photo: { value: null } },
    vertexShader: `
      varying vec3 roomPosition;
      void main() {
        roomPosition = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
      }`,
    fragmentShader: `
      #include <common>
      uniform sampler2D photo;
      varying vec3 roomPosition;
      void main() {
        vec2 uv = equirectUv(normalize(roomPosition));
        vec2 dx = dFdx(uv), dy = dFdy(uv);
        dx.x -= round(dx.x);
        dy.x -= round(dy.x);
        gl_FragColor = textureGrad(photo, uv, dx * 2.5, dy * 2.5);
        #include <colorspace_fragment>
      }`,
  });
  const room = mesh(scene, new T.BoxGeometry(4600, 2900, 4200), walls, 0, deskY + 710, 0);
  room.visible = false;
  return panorama => {
    // Reflections only need a low-resolution copy. PMREM memory scales quadratically.
    const light = document.createElement('canvas');
    light.width = 1024;
    light.height = 512;
    light.getContext('2d').drawImage(panorama, 0, 0, light.width, light.height);
    const reflection = new T.CanvasTexture(light);
    reflection.colorSpace = T.SRGBColorSpace;
    reflection.mapping = T.EquirectangularReflectionMapping;
    const photo = new T.CanvasTexture(panorama);
    photo.colorSpace = T.SRGBColorSpace;
    photo.wrapS = T.RepeatWrapping;
    walls.uniforms.photo.value?.dispose();
    scene.environment?.dispose();
    walls.uniforms.photo.value = photo;
    scene.environment = reflection;
    room.visible = true;
    invalidate();
  };
}

// Soft ambient occlusion near the case complements the directional shadow.
// It fades as the bottom of the device lifts away from the desk.
function contactShadow(desk) {
  const canvas = document.createElement('canvas');
  canvas.width = 480;
  canvas.height = 360;
  const ctx = canvas.getContext('2d');
  ctx.beginPath();
  ctx.roundRect(72, 72, 336, 216, 16);
  ctx.fillStyle = '#120905';
  ctx.shadowColor = '#120905';
  for (const blur of [38, 12]) {
    ctx.shadowBlur = blur;
    ctx.fill();
  }
  const material = new T.MeshBasicMaterial({
    map: new T.CanvasTexture(canvas), transparent: true, depthWrite: false,
  });
  const patch = mesh(desk, new T.PlaneGeometry(120, 90), material, 0, .04, 0);
  patch.renderOrder = -1;
  patch.rotation.x = -Math.PI / 2;
  return material;
}

function stationery(desk) {
  const notebook = new T.Group();
  notebook.position.set(-149, 0, -68);
  notebook.rotation.y = -.21;
  desk.add(notebook);
  const linen = finish(0x42605d);
  const horizontal = [-Math.PI / 2, 0, 0];
  for (const y of [.65, 12.35]) {
    solid(notebook, 132, 188, 1.3, 6, linen, [0, y, 0], horizontal, .32);
  }
  solid(notebook, 129, 184, 10.4, 5, finish(0xe8ddc6), [0, 6.5, 0], horizontal, .45);
  solid(notebook, 6, 188.6, 13.8, 1, finish(0x253b39), [49, 6.9, 0], horizontal, .34);

  // Lacquered pencil, ferrule and eraser, with its long axis along local Y.
  const pencil = new T.Group();
  pencil.position.set(79, 3.73, -20);
  pencil.rotation.set(Math.PI / 2, .12, 0, 'YXZ');
  desk.add(pencil);
  function section(top, base, length, y, material, sides = 24) {
    mesh(pencil, new T.CylinderGeometry(top, base, length, sides), material, 0, y, 0);
  }
  section(4.1, 4.1, 135, 0, finish(0xbd6820), 6);
  section(4.1, .8, 14, -74.5, finish(0xe4ba88), 6);
  section(.8, .1, 3, -83, finish(0x353339));
  const brass = finish(0xc9a970, .34, .68);
  section(3.64, 3.64, 11, 73, brass);
  for (const y of [69, 71, 76]) section(3.73, 3.73, .65, y, brass);
  section(3.46, 3.46, 6, 81.5, finish(0xb57563));
}

export function createStudy(scene, renderer, keyLight, device, invalidate) {
  const loader = new T.TextureLoader();
  const setPanorama = createRoom(scene, invalidate);
  const desk = new T.Group();
  scene.add(desk);
  desk.position.y = deskY;
  const wood = loader.load(new URL('./assets/wood_table_001_diff_2k.jpg', import.meta.url).href, invalidate);
  wood.colorSpace = T.SRGBColorSpace;
  wood.wrapS = wood.wrapT = T.RepeatWrapping;
  wood.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  wood.center.set(.5, .5);
  wood.rotation = Math.PI / 2;
  wood.repeat.set(1.1, .55);
  const oak = finish(0xffffff, .66);
  // A light oil finish softens high-frequency contrasts in the scanned grain.
  oak.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
      diffuseColor.rgb = diffuseColor.rgb * vec3(.85, 1.1, 1.35) + vec3(.095, .057, .034);`);
  };
  oak.map = wood;
  const slab = mesh(desk, new T.BoxGeometry(1400, 32, 700), oak, 0, -16, -65);
  slab.renderOrder = -2;
  slab.receiveShadow = true;
  const leg = new T.BoxGeometry(52, 708, 52);
  for (const x of [-630, 630]) {
    for (const z of [-361, 231]) mesh(desk, leg, oak, x, -386, z);
  }
  stationery(desk);
  const contact = contactShadow(desk);

  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  keyLight.castShadow = true;
  const shadow = keyLight.shadow;
  shadow.mapSize.set(1024, 1024);
  Object.assign(shadow.camera, { left: -200, right: 200, top: 200, bottom: -200, near: 10, far: 520 });
  shadow.camera.updateProjectionMatrix();
  shadow.radius = 4;
  shadow.bias = -.00035;
  const props = new Set();
  oak.transparent = true;
  desk.traverse(node => {
    if (!node.isMesh || node.material === oak || node.material === contact) return;
    props.add(node.material);
    node.material.transparent = true;
    node.castShadow = true;
  });
  device.traverse(node => {
    if (node.isMesh && node.material.visible !== false && !node.material.transparent) node.castShadow = true;
  });

  // Compute support once per change in pose, not on display or camera updates.
  let occlusion;
  function rest() {
    const previous = device.position.y;
    device.position.y = 0;
    device.updateMatrixWorld(true);
    let lowest = Infinity;
    device.traverseVisible(node => {
      if (!node.isMesh || !node.castShadow || node.isInstancedMesh) return;
      const p = node.geometry.attributes.position;
      const m = node.matrixWorld.elements;
      for (let i = 0; i < p.count; ++i) {
        const y = m[1] * p.getX(i) + m[5] * p.getY(i) + m[9] * p.getZ(i) + m[13];
        lowest = Math.min(lowest, y);
      }
    });
    device.position.y = deskY - lowest;
    occlusion = .85 * Math.exp(-Math.abs(device.position.y) / 5);
    renderer.shadowMap.needsUpdate = true;
    return device.position.y - previous;
  }

  return {
    rest, setPanorama,
    update(camera) {
      // Clear the stationery first so the camera cannot enter a solid prop.
      const height = camera.position.y - deskY;
      desk.visible = height > 0;
      oak.opacity = T.MathUtils.smoothstep(height, 0, 14);
      contact.opacity = occlusion * oak.opacity;
      const opacity = T.MathUtils.smoothstep(height, 14, 29);
      for (const material of props) material.opacity = opacity;
    },
  };
}
