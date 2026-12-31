// A SHIP'S SURFACES AS A .glb, the one model format Star System Explorer 3 keeps colours from (it
// takes .stl and .obj too, but paints those in a single tint). glTF 2.0, one primitive per colour.
import { hex, sha256 } from './sha256';

export interface Coat { name: string; colour: [number, number, number]; roughness: number; metalness: number }
export interface Mesh { coat: Coat; positions: Float32Array; normals: Float32Array; indices: Uint32Array }

const FLOAT = 5126;
const UINT = 5125;

export function writeGlb(name: string, meshes: Mesh[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  const bufferViews: object[] = [];
  const accessors: object[] = [];
  let offset = 0;
  const add = (data: Float32Array | Uint32Array, type: 'VEC3' | 'SCALAR', target: number, more: object = {}) => {
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: data.byteLength, target });
    accessors.push({
      bufferView: bufferViews.length - 1, componentType: data instanceof Float32Array ? FLOAT : UINT,
      count: type === 'VEC3' ? data.length / 3 : data.length, type, ...more
    });
    chunks.push(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    offset += data.byteLength;
    return accessors.length - 1;
  };
  const primitives = meshes.map((m, i) => {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    m.positions.forEach((v, k) => { min[k % 3] = Math.min(min[k % 3], v); max[k % 3] = Math.max(max[k % 3], v); });
    return {
      attributes: { POSITION: add(m.positions, 'VEC3', 34962, { min, max }), NORMAL: add(m.normals, 'VEC3', 34962) },
      indices: add(m.indices, 'SCALAR', 34963),
      material: i
    };
  });
  const gltf = {
    asset: { version: '2.0', generator: 'starsystem-convert' },
    scene: 0, scenes: [{ nodes: [0] }], nodes: [{ name, mesh: 0 }], meshes: [{ name, primitives }],
    materials: meshes.map(({ coat }) => ({
      name: coat.name,
      doubleSided: true,
      pbrMetallicRoughness: { baseColorFactor: [...coat.colour, 1], metallicFactor: coat.metalness, roughnessFactor: coat.roughness }
    })),
    accessors, bufferViews, buffers: [{ byteLength: offset }]
  };
  const json = new TextEncoder().encode(JSON.stringify(gltf));
  const jsonLength = Math.ceil(json.length / 4) * 4;
  const out = new Uint8Array(12 + 8 + jsonLength + 8 + offset);
  const view = new DataView(out.buffer);
  const u32 = (at: number, ...v: number[]) => v.forEach((x, i) => view.setUint32(at + 4 * i, x, true));
  u32(0, 0x46546c67, 2, out.length, jsonLength, 0x4e4f534a);
  out.fill(0x20, 20, 20 + jsonLength);
  out.set(json, 20);
  u32(20 + jsonLength, offset, 0x004e4942);
  let at = 28 + jsonLength;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

export const hashOf = (b: Uint8Array) => hex(sha256(b));
