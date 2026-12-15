import * as T from 'three';
import { mergeVertices, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';

export async function loadPrints() {
  const loader = new T.TextureLoader();
  const [front, bottom, rear, grove] = await Promise.all(['05', '06', '11', '12'].map(async id => {
    const map = await loader.loadAsync(new URL(`./assets/textures/Cardputer-Adv_${id}.webp`, import.meta.url).href);
    map.colorSpace = T.SRGBColorSpace;
    map.anisotropy = 8;
    return new T.MeshStandardMaterial({ map, roughness: .72 });
  }));
  return { front, bottom, rear, grove };
}

// Only shade triangles inside a single opening. The shell also contains
// long triangles connecting adjacent holes on the outer surface.
function recess(position, i) {
  const x = position.getX(i), y = position.getY(i), z = position.getZ(i);
  if (x > 39 && y > 1.3 && y < 5.7 && z > -19.6 && z < -12.7) return 'speaker';
  if (x > -34.3 && x < -32.2 && z > -9.7 && z < -7.5 && y > 7) {
    return x < -33.25 ? 'micLeft' : 'micRight';
  }
  if (y >= 8.59 && Math.hypot(x + 29, z + 9) < 2.06) return 'left';
  if (y >= 8.59 && Math.hypot(x - 12.5, z + 9) < 2.06) return 'right';
}

// Project the original 1200 px photos onto the recessed CAD faces. The CAD
// boundaries keep holes, cutouts and embossed lettering free of printed ink.
function printFaces(geometry, base, prints, faces) {
  const { position } = geometry.attributes;
  const uv = new T.BufferAttribute(new Float32Array(position.count * 2), 2);
  const batches = Array.from({ length: faces.length + 1 }, () => []);
  const recesses = [], engraving = [];
  const onPlane = (i, axis, value) =>
    Math.abs(position.getComponent(i, axis) - value) < .001 &&
    Math.abs(position.getComponent(i + 1, axis) - value) < .001 &&
    Math.abs(position.getComponent(i + 2, axis) - value) < .001;
  for (let i = 0; i < position.count; i += 3) {
    const face = faces.findIndex(({ axis, value, leftOf = Infinity }) =>
      onPlane(i, axis, value)
      && position.getX(i) < leftOf);
    // The molded M5 logo shares the depth of the ADV sticker recess.
    if (face < 0 && onPlane(i, 1, 10.4)) {
      engraving.push(i, i + 1, i + 2);
      continue;
    }
    const hole = face < 0 && recess(position, i);
    if (hole && hole === recess(position, i + 1) && hole === recess(position, i + 2)
      && !(hole === 'speaker' && onPlane(i, 0, 42))) {
      recesses.push(i, i + 1, i + 2);
      continue;
    }
    batches[face + 1].push(i, i + 1, i + 2);
    if (face < 0) continue;
    for (let j = i; j < i + 3; j++) {
      const [u, v] = faces[face].project(position.getX(j), position.getY(j), position.getZ(j));
      uv.setXY(j, u / 1200, 1 - v / 1200);
    }
  }
  geometry.setAttribute('uv', uv);
  const materials = [base, ...faces.map(face => prints[face.photo])];
  if (recesses.length) {
    batches.push(recesses);
    materials.push(new T.MeshStandardMaterial({ color: 0x303034 }));
  }
  if (engraving.length) {
    batches.push(engraving);
    materials.push(new T.MeshStandardMaterial({ color: 0xbababb }));
  }
  const indices = [];
  batches.forEach((batch, index) => {
    geometry.addGroup(indices.length, batch.length, index);
    for (const i of batch) indices.push(i);
  });
  geometry.setIndex(indices);
  return materials;
}

// The rear sticker bridges the narrow slot above the card reader. Use the
// four rim vertices so the print is continuous, with no overlapping faces.
function bridgeRearSlot(source) {
  const { position } = source.attributes;
  const rim = [];
  for (let i = 0; i < position.count; i++) {
    if (Math.abs(position.getZ(i) + 26.8) > .001) continue;
    const x = position.getX(i), y = position.getY(i);
    if (x > -14 && x < -1 && y > 6 && y < 7.4) rim.push(i);
  }
  if (rim.length !== 4) return;
  rim.sort((a, b) => position.getY(a) - position.getY(b) || position.getX(a) - position.getX(b));
  const [a, b, c, d] = rim;
  source.setIndex([...source.index.array, a, c, b, b, c, d]);
}

export function cadPart(name, source, base, prints) {
  // Split hard corners before welding. Averaging across the bore walls and
  // large, thin shell triangles previously bent highlights across flat panels.
  if (name === 'top') bridgeRearSlot(source);
  const geometry = toCreasedNormals(source, T.MathUtils.degToRad(32));
  let materials = base;
  if (name === 'top') {
    materials = printFaces(geometry, base, prints, [
      { photo: 'front', axis: 1, value: 10.4, leftOf: -22,
        project: (x, y, z) => [600 + x * 10.1, 596 + z * 9.92] },
      { photo: 'rear', axis: 2, value: -26.8,
        project: (x, y) => [601 - x * 12.3, 613 - y * 12.25 - x * .05] },
      { photo: 'grove', axis: 0, value: -41.8,
        project: (x, y, z) => [596 + z * 13.05, 610 - y * 13] },
    ]);
  } else if (name === 'bottom') {
    materials = printFaces(geometry, base, prints, [
      { photo: 'bottom', axis: 1, value: -8.8,
        project: (x, y, z) => [600 - x * 9.96, 599 + z * 9.9] },
    ]);
  }
  return new T.Mesh(mergeVertices(geometry), materials);
}

export function stampLabel(device, front) {
  // Chamfered adhesive label over the Stamp module, clear of its USB socket.
  const outline = new T.Shape();
  outline.moveTo(-10.8, -8.55);
  outline.lineTo(10.8, -8.55);
  outline.lineTo(11.65, -7.7);
  outline.lineTo(11.65, 7.7);
  outline.lineTo(10.8, 8.55);
  outline.lineTo(-10.8, 8.55);
  outline.lineTo(-11.65, 7.7);
  outline.lineTo(-11.65, -7.7);
  outline.closePath();
  const geometry = new T.ExtrudeGeometry(outline, { depth: .08, bevelEnabled: false });
  const { position, uv } = geometry.attributes;
  for (let i = 0; i < position.count; i++) {
    uv.setXY(i, (881 + position.getX(i) * 10) / 1200, 1 - (432 - position.getY(i) * 10) / 1200);
  }
  const label = new T.Mesh(geometry, front);
  label.rotation.x = -Math.PI / 2;
  label.position.set(27.8, 10.67, -16.47);
  device.add(label);
}
