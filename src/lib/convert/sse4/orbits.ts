// WHERE THINGS ARE ON THEIR ORBITS AT THE CAMPAIGN'S DATE.
//
// SSE4 dates an orbit from an epoch that is often the birth of the universe, 4e17 seconds ago, and
// SSE3 counts milliseconds from 1970. So the place on the orbit is carried forward to the campaign's
// date here and that date becomes the SSE3 epoch. This is Kepler's third law and no more; the test
// holds it against the kernel's own positions.
import { sha256 } from './sha256';
import { num, str, type Row } from './campaign';

export const G = 6.6743e-11;
const TAU = 2 * Math.PI;

// 2 pi to fifty figures, times 2^200, for angles of billions of turns.
const ONE = 200n;
const TAU_FIXED = (62831853071795864769252867665590057683943387987502n << ONE) / 10n ** 49n;

/** `rate` (radians a second) times a whole number of seconds, within one turn. */
export function angleAfter(rate: number, seconds: bigint): number {
  if (!(rate > 0) || seconds === 0n) return 0;
  // The rate exactly as the double holds it: a whole number times a power of two.
  const v = new DataView(new ArrayBuffer(8));
  v.setFloat64(0, rate);
  const raw = v.getBigUint64(0);
  const exp = Number((raw >> 52n) & 0x7ffn);
  const mant = (raw & ((1n << 52n) - 1n)) | (exp ? 1n << 52n : 0n);
  const shift = ONE + BigInt((exp || 1) - 1075);
  if (shift < 0n) return 0;
  let x = ((mant * seconds) << shift) % TAU_FIXED;
  if (x < 0n) x += TAU_FIXED;
  return Number(x >> (ONE - 60n)) / 2 ** 60;
}

const M64 = (1n << 64n) - 1n;
const mix64 = (z: bigint): bigint => {
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & M64;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & M64;
  return z ^ (z >> 31n);
};
const bytesOf = (s: string) => new TextEncoder().encode(s);
const len = (n: number) => { const b = new Uint8Array(8); new DataView(b.buffer).setUint32(4, n); return b; };
const join = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};
const said = (s: string) => { const b = bytesOf(s); return join(len(b.length), b); };

/**
 * The place SSE4 gives a body on its orbit when nothing says where it is: a draw from the universe's
 * seed and the body's address (SSE4's `sse.draw.v2`, stream `orbit.phase.v1`), so a moon comes across
 * where the GM saw it.
 */
export function drawnPhase(seed: string, address: string): number {
  const key = sha256(join(said('sse.seed.v1'), bytesOf(seed)));
  const below = address.slice(address.indexOf('/') + 1);
  const d = new DataView(sha256(join(said('sse.draw.v2'), key, said(below), said('orbit.phase.v1'))).buffer);
  const u = mix64(mix64(d.getBigUint64(8)) ^ d.getBigUint64(0));
  return (Number(u >> 11n) / 2 ** 53) * TAU;
}

export interface Elements { a_m: number; e: number; i: number; node: number; peri: number; mean: number }

// The planets of the real Solar System. SSE4 moves these by published theories (VSOP87, ELP) instead of a
// fixed ellipse, so its file holds only a size and a shape for them. JPL's approximate mean elements
// put each within a fraction of a degree for 1800 to 2050: E. M. Standish, "Keplerian Elements for
// Approximate Positions of the Major Planets", table 1. Per row: a (au), e, inclination, mean
// longitude, longitude of perihelion, node (degrees), then the change of each in a century.
const PLANETS: Record<string, number[]> = {
  mer: [0.38709927, 0.20563593, 7.00497902, 252.2503235, 77.45779628, 48.33076593, 0.00000037, 0.00001906, -0.00594749, 149472.67411175, 0.16047689, -0.12534081],
  ven: [0.72333566, 0.00677672, 3.39467605, 181.9790995, 131.60246718, 76.67984255, 0.0000039, -0.00004107, -0.0007889, 58517.81538729, 0.00268329, -0.27769418],
  emb: [1.00000261, 0.01671123, -0.00001531, 100.46457166, 102.93768193, 0, 0.00000562, -0.00004392, -0.01294668, 35999.37244981, 0.32327364, 0],
  mar: [1.52371034, 0.0933941, 1.84969142, -4.55343205, -23.94362959, 49.55953891, 0.00001847, 0.00007882, -0.00813131, 19140.30268499, 0.44441088, -0.29257343],
  jup: [5.202887, 0.04838624, 1.30439695, 34.39644051, 14.72847983, 100.47390909, -0.00011607, -0.00013253, -0.00183714, 3034.74612775, 0.21252668, 0.20469106],
  sat: [9.53667594, 0.05386179, 2.48599187, 49.95424423, 92.59887831, 113.66242448, -0.0012506, -0.00050991, 0.00193609, 1222.49362201, -0.41897216, -0.28867794],
  ura: [19.18916464, 0.04725744, 0.77263783, 313.23810451, 170.9542763, 74.01692503, -0.00196176, -0.00004397, -0.00242939, 428.48202785, 0.40805281, 0.04240589],
  nep: [30.06992276, 0.00859048, 1.77004347, -55.12002969, 44.96476227, 131.78422574, 0.00026291, 0.00005105, 0.00035372, 218.45945325, -0.32241464, -0.00508664],
  // The Moon about the Earth, mean elements to the ecliptic: J. Meeus, "Astronomical Algorithms", ch. 47.
  moon: [0.00256955, 0.0549, 5.145, 218.3164477, 83.3532465, 125.0445479, 0, 0, 0, 481267.88123421, 4069.0137287, -1934.1362891]
};
const AU_M = 1.495978707e11;
const RAD = Math.PI / 180;
const turn = (x: number) => ((x % TAU) + TAU) % TAU;

/** A real planet's orbit `sinceJ2000` seconds after J2000, by the name of the theory SSE4 moves it with. */
export function measuredOrbit(motion: string, sinceJ2000: number): Elements | null {
  const p = PLANETS[/^(?:vsop87a|elpmpp02)\.(\w+)$/.exec(motion)?.[1] ?? ''];
  if (!p) return null;
  const t = sinceJ2000 / (36525 * 86400);
  const [a, e, i, l, w, n] = [0, 1, 2, 3, 4, 5].map((k) => p[k] + p[k + 6] * t);
  // The Earth's plane is the reference plane: a hair below zero is zero with the node turned about.
  const flip = i < 0 ? 180 : 0;
  return { a_m: a * AU_M, e, i: Math.abs(i) * RAD, node: turn((n + flip) * RAD), peri: turn((w - n - flip) * RAD), mean: turn((l - w) * RAD) };
}

/** A body's orbit at `nowS`. `mu` is the pull it moves under; `from` says how its place was known. */
export function orbitAt(
  address: string, row: Row, mu: number, ctx: { nowS: bigint; presentS: bigint; j2000S: bigint; seed: string | null }
): { el: Elements; from: 'stated' | 'measured' | 'drawn' | 'unknown' } | null {
  const a_m = num(row['orbit.semi_major_axis']);
  if (a_m === undefined || !(a_m > 0)) return null;
  const byHand = row['orbit.by_hand'] !== undefined;
  const motion = str(row['orbit.motion']);
  if (motion && !byHand) {
    const el = measuredOrbit(motion, Number(ctx.nowS - ctx.j2000S));
    if (el) return { el, from: 'measured' };
  }
  const stated = num(row['orbit.mean_anomaly_at_epoch']);
  const from = stated !== undefined ? 'stated' : ctx.seed !== null ? 'drawn' : 'unknown';
  const m0 = stated ?? (ctx.seed !== null ? drawnPhase(ctx.seed, address) : 0);
  const at = row['orbit.epoch'];
  const after = num(row['orbit.epoch_from_present']);
  const epoch = at !== undefined && at !== null
    ? (typeof at === 'bigint' ? at : BigInt(Math.round(num(at) ?? 0)))
    : after !== undefined ? ctx.presentS + BigInt(Math.round(after)) : 0n;
  return {
    el: {
      a_m,
      e: num(row['orbit.eccentricity']) ?? 0,
      i: num(row['orbit.inclination']) ?? 0,
      node: num(row['orbit.ascending_node']) ?? 0,
      peri: num(row['orbit.argument_of_periapsis']) ?? 0,
      mean: turn(m0 + angleAfter(Math.sqrt(mu / (a_m * a_m * a_m)), ctx.nowS - epoch))
    },
    from
  };
}

/** Where an orbit puts a body, metres from what it goes round. For tests and nothing else. */
export function placeOf(el: Elements): [number, number, number] {
  let E = el.mean;
  for (let k = 0; k < 60; k++) E -= (E - el.e * Math.sin(E) - el.mean) / (1 - el.e * Math.cos(E));
  const x = el.a_m * (Math.cos(E) - el.e), y = el.a_m * Math.sqrt(1 - el.e * el.e) * Math.sin(E);
  const [cw, sw, cn, sn, ci, si] = [Math.cos(el.peri), Math.sin(el.peri), Math.cos(el.node), Math.sin(el.node), Math.cos(el.i), Math.sin(el.i)];
  const [u, v] = [x * cw - y * sw, x * sw + y * cw];
  return [u * cn - v * ci * sn, u * sn + v * ci * cn, v * si];
}
