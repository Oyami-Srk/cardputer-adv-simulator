import * as T from 'three';
import { mergeVertices, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';

export function roundedGeometry(width, height, depth, radius, bevel = 0) {
  const x = width / 2 - bevel, y = height / 2 - bevel;
  const r = Math.min(radius - bevel, x, y);
  const shape = new T.Shape();
  shape.moveTo(-x + r, -y);
  shape.lineTo(x - r, -y);
  shape.quadraticCurveTo(x, -y, x, -y + r);
  shape.lineTo(x, y - r);
  shape.quadraticCurveTo(x, y, x - r, y);
  shape.lineTo(-x + r, y);
  shape.quadraticCurveTo(-x, y, -x, y - r);
  shape.lineTo(-x, -y + r);
  shape.quadraticCurveTo(-x, -y, -x + r, -y);
  const geom = new T.ExtrudeGeometry(shape, {
    depth: depth - 2 * bevel, bevelEnabled: bevel > 0, bevelThickness: bevel,
    bevelSize: bevel, bevelSegments: 2, curveSegments: 5,
  });
  geom.translate(0, 0, -depth / 2 + bevel);
  return mergeVertices(toCreasedNormals(geom, Math.PI / 3));
}

export function solid(parent, width, height, depth, radius, material, position, rotation, bevel = 0) {
  const mesh = new T.Mesh(roundedGeometry(width, height, depth, radius, bevel), material);
  mesh.position.set(...position);
  mesh.rotation.set(...rotation);
  parent.add(mesh);
  return mesh;
}

const horizontal = [-Math.PI / 2, 0, 0];
const rear = [0, Math.PI, 0];
const right = [0, Math.PI / 2, 0];
const left = [0, -Math.PI / 2, 0];

function material(color, roughness = .63, metalness = .05) {
  return new T.MeshStandardMaterial({ color, roughness, metalness });
}

function screwGeometry() {
  // Local Y = 0 is the bearing surface. Continue the turned profile into
  // six straight socket walls, with a chamfer at the mouth and a blind floor.
  const positions = [], indices = [];
  const segments = 48;
  function ring(radius, y, hex = false) {
    const start = positions.length / 3;
    for (let i = 0; i < segments; i++) {
      const angle = 2 * Math.PI * i / segments;
      const r = hex ? radius / Math.cos(angle % (Math.PI / 3) - Math.PI / 6) : radius;
      positions.push(r * Math.cos(angle), y, r * Math.sin(angle));
      if (start) {
        const a = start + i, b = start + (i + 1) % segments;
        indices.push(a - segments, a, b, a - segments, b, b - segments);
      }
    }
  }
  ring(.88, -2.4);
  ring(.98, -2.3);
  ring(.98, 0);
  ring(1.58, 0);
  ring(1.74, .13);
  ring(1.74, 1.32);
  ring(1.71, 1.43);
  ring(1.63, 1.53);
  ring(1.51, 1.58);
  ring(.84, 1.58, true);
  const recess = indices.length;
  ring(.75, 1.48, true);
  ring(.75, .62, true);
  const last = positions.length / 3 - segments;
  for (let i = 1; i < segments - 1; i++) {
    indices.push(last, last + i + 1, last + i, 0, i, i + 1);
  }
  const geometry = new T.BufferGeometry();
  geometry.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  const result = mergeVertices(toCreasedNormals(geometry, Math.PI / 5));
  result.addGroup(0, recess, 0);
  result.addGroup(recess, indices.length - recess, 1);
  return result;
}

function installScrews(device) {
  const geometry = screwGeometry();
  const surfaces = [material(0xd1d2d4, .31, .4), material(0x39393d, .55, .35)];
  for (const x of [-29, 12.5]) {
    // Measured from the annular seats in the two shell meshes (millimetres).
    for (const y of [8.6, -7]) {
      const screw = new T.Mesh(geometry, surfaces);
      screw.position.set(x, y, -9);
      screw.rotation.set(y > 0 ? 0 : Math.PI, x < 0 ? .19 : -.21, 0);
      device.add(screw);
    }
  }
}

export function detailEnclosure(device, lid, screenPosition, cream, graphite, bezel) {
  const inner = material(0x282b2b);
  const well = material(0x0d1114);
  const seam = material(0x434642);
  const nickel = material(0xa8adb0, .35, .52);
  const pin = material(0xb79c55, .38, .45);
  const pale = material(0xe6e3d8);

  // The STL contains the two injection-molded shells. The joined perimeter and
  // internal keyboard membrane are separate parts on the assembled device.
  solid(device, 83.25, 53.35, 1.28, 2.6, seam, [0, -.5, 0], horizontal, .11);
  solid(device, 79.4, 50.1, 4.5, 2.2, inner, [0, -2.14, 0], horizontal);
  solid(device, 80.2, 30.9, 1.35, 1.7, well, [0, 5.28, 11.1], horizontal, .08);
  solid(device, 80.2, 20.5, 1.4, 1.9, inner, [0, 6.18, -15.8], horizontal);
  solid(device, 80.2, 5.6, .65, 1, inner, [0, 3.5, -23.75], rear);

  solid(device, 23.55, 17.45, .68, .85, bezel, [27.8, 10.33, -16.47], horizontal, .12);
  solid(device, 26.4, 16.4, 1.44, .45, bezel, [-8.75, 9.73, -16.5], horizontal, .11);
  installScrews(device);

  for (const x of [-36, -20, 20, 36]) {
    const socket = new T.Mesh(new T.CylinderGeometry(2.46, 2.46, .48, 26), well);
    socket.position.set(x, -5.28, -23);
    device.add(socket);
  }
  for (const x of [-28, 28]) {
    const nut = new T.Mesh(new T.CylinderGeometry(1.12, 1.12, .65, 6), pin);
    nut.position.set(x, -5.02, -23);
    device.add(nut);
    const hole = new T.Mesh(new T.CylinderGeometry(.62, .62, .026, 12), well);
    hole.position.set(x, -5.36, -23);
    device.add(hole);
  }

  // Each visible port has a recessed, opaque end and physical contacts.
  solid(device, 7.8, 4.6, .8, 2.2, well, [9, 3.45, -26.53], rear);
  solid(device, 12.6, 1.75, 1.25, .46, well, [-12.9, 1.30, -26.30], rear, .10);
  solid(device, 11.2, .48, .32, .22, nickel, [-12.9, .73, -26.93], rear);
  solid(device, 2.25, 2.15, .7, .9, well, [-32.2, 1.07, -26.64], rear);
  solid(device, 1.27, 1.45, .42, .55, material(0x51261d, .32), [-32.2, 1.19, -26.98], rear);

  solid(device, 18.9, 5.0, .30, .37, graphite, [0, -2.63, -26.90], rear);
  for (let row = 0; row < 2; row++) {
    for (let col = 0; col < 7; col++) {
      const x = (col - 3) * 2.53, y = -1.35 - row * 2.53;
      solid(device, 1.94, 1.94, .13, .22, well, [x, y, -27.08], rear);
      solid(device, .49, .49, .13, .13, pin, [x, y, -27.16], rear);
    }
  }

  // Stamp USB-C and the headset jack sit behind the modeled right-wall openings.
  solid(device, 8.8, 3.2, 1.20, 1.19, nickel, [41.35, 8.53, -16.55], right, .12);
  solid(device, 7.85, 2.42, .25, .97, well, [42.00, 8.53, -16.55], right);
  solid(device, 6.04, .47, .23, .19, inner, [42.16, 8.52, -16.55], right);
  solid(device, 5.7, .11, .16, .04, pin, [42.26, 8.73, -16.55], right);
  const jack = new T.Mesh(new T.RingGeometry(1.74, 2.38, 32), bezel);
  jack.position.set(41.99, -3.06, -16.55);
  jack.rotation.y = Math.PI / 2;
  device.add(jack);
  const jackWell = new T.Mesh(new T.CircleGeometry(1.92, 28), well);
  jackWell.position.set(41.32, -3.06, -16.55);
  jackWell.rotation.y = Math.PI / 2;
  device.add(jackWell);

  solid(device, 10.7, 5.1, 1.42, .55, pale, [-41.13, 3.31, -19.0], left, .10);
  solid(device, 8.88, 3.38, .22, .37, well, [-41.93, 3.31, -19.0], left);
  for (let i = 0; i < 4; i++) {
    solid(device, .57, .58, .23, .09, pin, [-42.06, 3.20, -22 + i * 2], left);
  }
  solid(device, 4.4, 1.7, .5, .32, well, [-41.87, 1.15, -8], left);
  solid(device, 1.22, 1.18, .35, .2, cream, [-42.08, 1.15, -7.55], left);

  // Seat the TFT against an opaque gasket. The exposed PCB and FPC are
  // retained in the Fusion mesh behind it, along with the separate lid walls.
  const lcdNormal = new T.Vector3(0, .5, Math.sqrt(3) / 2);
  const gasketCenter = screenPosition.clone().add(new T.Vector3(3.2, 0, 0)).addScaledVector(lcdNormal, -.76);
  solid(lid, 79.9, 49.6, .92, 1.8, bezel, gasketCenter.toArray(), [-Math.PI / 6, 0, 0], .10);
  const glassCenter = screenPosition.clone().addScaledVector(lcdNormal, -.16);
  solid(lid, 61, 46.0, .28, .9, well, glassCenter.toArray(), [-Math.PI / 6, 0, 0], .08);
}
