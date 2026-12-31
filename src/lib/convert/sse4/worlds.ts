// A WORLD'S AIR, SEA AND MAKE-UP, from SSE4's figures (pascals, mole shares, kilograms of water) to
// SSE3's (bar, shares by formula, cover and depth). The inverse of SSE4's own V3 importer
// (star-system-explorer, crates/sse-import-v3), so a world that goes there and back is unchanged.
import type { Atmosphere, Hydrosphere, Makeup } from '$lib/vendor/types';
import { num, str, type Row } from './campaign';

const EARTH_KG = 5.972e24;
const OCEAN_KG = 1.4e21;
/** SSE4's importer: a V3 sea of this many cubic metres is one Earth ocean. */
const OCEAN_M3 = 1.335e18;
/** The depth SSE4 gives a V3 sea that does not say. */
const DEFAULT_DEPTH_M = 3688;
const EARTH_COVER = 0.71;
/** Cold water turns to ice under about this much weight, whatever lies on top (ice VI and VII). */
const WATER_FREEZES_AT_PA = 2.2e9;

/** Gas under which no ground is to be seen (SSE4's `deep_envelope`). */
export function deepEnvelope(f: Row): boolean {
  const share = num(f['atmosphere.h2_envelope_fraction']);
  if (share !== undefined) return share > 1e-3;
  const m = num(f['body.mass']), r = num(f['body.radius']);
  return !!m && !!r && m > 10 * EARTH_KG && m / ((4 / 3) * Math.PI * r ** 3) < 2500;
}

// Formulas SSE3 writes with a capital in the middle or two letters to an element.
const FORMULA: Record<string, string> = {
  n2: 'N2', o2: 'O2', o3: 'O3', h2: 'H2', he: 'He', h: 'H', co2: 'CO2', co: 'CO', ch4: 'CH4', nh3: 'NH3', h2o: 'H2O', h2s: 'H2S', so2: 'SO2', so: 'SO',
  ar: 'Ar', ne: 'Ne', kr: 'Kr', xe: 'Xe', rn: 'Rn', cl2: 'Cl2', f2: 'F2', hcl: 'HCl', hf: 'HF', hcn: 'HCN', ph3: 'PH3', c2h2: 'C2H2', c2h4: 'C2H4', c2h6: 'C2H6', c3h8: 'C3H8',
  na: 'Na', k: 'K', s: 'S', s2: 'S2', no: 'NO', no2: 'NO2', n2o: 'N2O', sio: 'SiO', tio: 'TiO', vo: 'VO', fe: 'Fe', mg: 'Mg', ocs: 'OCS', cos: 'OCS', h2so4: 'H2SO4', sf6: 'SF6'
};
const formula = (g: string) => FORMULA[g] ?? g.replace(/[a-z]/g, (c) => c.toUpperCase());

const same = (a: number | undefined, b: number | undefined) =>
  a !== undefined && b !== undefined && Math.abs(a - b) <= 1e-6 * Math.max(Math.abs(a), Math.abs(b), 1e-12);

export function airOf(f: Row, deep: boolean, kept: unknown): Atmosphere | null {
  const old = kept && typeof kept === 'object' ? (kept as Atmosphere) : undefined;
  const oldKey = new Map(Object.keys(old?.composition ?? {}).map((k) => [k.toLowerCase(), k]));
  const shares: [string, number][] = [];
  for (const [k, v] of Object.entries(f)) {
    const g = /^atmosphere\.composition\.(\w+)$/.exec(k)?.[1];
    const x = num(v);
    if (g && x !== undefined && x > 0) shares.push([oldKey.get(g) ?? formula(g), x]);
  }
  const pa = num(f['atmosphere.surface_pressure']);
  if (!shares.length && !(pa && pa > 0)) return old && pa === undefined ? old : null;
  // Below a billionth of a bar with nothing named is no air at all.
  if (!shares.length && pa! < 1e-4) return null;
  shares.sort((a, b) => b[1] - a[1]);
  const bar = pa !== undefined ? pa / 1e5 : undefined;
  if (old && same(bar ?? old.pressure_bar, old.pressure_bar) && shares.every(([g, x]) => same(x, old.composition?.[g]) || same(x, (old.composition?.[g] ?? NaN) / 100))) return old;
  return {
    name: '',
    composition: Object.fromEntries(shares.map(([g, x]) => [g, Number(x.toPrecision(6))])),
    ...(shares.length ? { main: shares[0][0] } : {}),
    // A world that is gas all the way down has no surface for a surface pressure. SSE3 gives such a
    // world 1 bar, the level its figures are quoted at, and reads nothing at all as no air.
    ...(deep ? { pressure_bar: 1 } : bar !== undefined ? { pressure_bar: Number(bar.toPrecision(6)) } : {})
  };
}

const LIQUID: Record<string, string> = {
  h2o: 'water', nh3: 'ammonia', ch4: 'methane', c2h6: 'ethane', n2: 'nitrogen', co2: 'carbon-dioxide', h2s: 'hydrogen-sulfide', h2so4: 'sulfuric-acid', so2: 'sulfur-dioxide'
};

/**
 * A sea's cover and depth from the mass of it. SSE4 has the mass and works the shoreline out from the
 * ground; SSE3 has a cover and a depth and no ground. The Earth ties them: its water, spread even,
 * would stand 2.6 km deep, and it covers 71%. Water spread half as deep covers less in step with the
 * width of a basin filling, so as the square root, and never more than everything.
 */
export function seaOf(f: Row, kept: unknown): { hydrosphere: Hydrosphere; guessed: boolean } | null {
  const old = kept && typeof kept === 'object' ? (kept as Hydrosphere) : undefined;
  const kg = num(f['hydrosphere.water_mass']);
  const r = num(f['body.radius']);
  if (kg === undefined || !r) return old ? { hydrosphere: old, guessed: false } : null;
  if (!(kg > 0)) return null;
  const area = 4 * Math.PI * r * r;
  const m3 = (kg / OCEAN_KG) * OCEAN_M3;
  const cover = old?.coverage;
  if (old && cover && Math.abs((cover * area * (old.depth_m ?? DEFAULT_DEPTH_M)) / m3 - 1) < 0.01) return { hydrosphere: old, guessed: false };

  const even = m3 / area;
  // A film of water thinner than a hand is damp ground, not a sea.
  if (even < 0.1) return null;
  const earth = OCEAN_M3 / (4 * Math.PI * 6.371e6 ** 2);
  const coverage = Math.min(1, EARTH_COVER * Math.sqrt(even / earth));
  // On a world that is half water, most of that is ice under the weight of the rest. SSE3 counts that
  // ice in the make-up, so the sea stops where it stops being one.
  const m = num(f['body.mass']);
  const floor = m ? WATER_FREEZES_AT_PA / (1000 * ((6.6743e-11 * m) / (r * r))) : Infinity;
  const salt = num(f['sea.dissolved.nacl']) ?? 0;
  const ammonia = num(f['sea.dissolved.nh3']) ?? 0;
  const liquid = str(f['sea.liquid']) ?? 'h2o';
  const composition = liquid === 'h2o' ? (ammonia > 0.1 ? 'water-ammonia' : salt >= 0.01 ? 'salty-water' : 'water') : (LIQUID[liquid] ?? 'water');
  return { hydrosphere: { composition, coverage: Number(coverage.toFixed(3)), depth_m: Math.round(Math.min(even / coverage, floor)) }, guessed: true };
}

export function makeupOf(f: Row): Makeup | null {
  const out: Record<string, number> = {};
  for (const k of ['metal', 'rock', 'carbon', 'ice', 'gas']) {
    const v = num(f[`makeup.${k}`]);
    if (v !== undefined && v > 0) out[k] = v;
  }
  if (!Object.keys(out).length) {
    const core = num(f['interior.core_mass_fraction']);
    const water = num(f['interior.water_mass_fraction']) ?? 0;
    const gas = num(f['atmosphere.h2_envelope_fraction']) ?? 0;
    if (core === undefined) return null;
    out.metal = core;
    out.ice = water;
    out.gas = gas;
    out.rock = Math.max(0, 1 - core - water - gas);
  }
  const sum = Object.values(out).reduce((a, b) => a + b, 0);
  if (!(sum > 0)) return null;
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v > 5e-5 * sum).map(([k, v]) => [k, Number((v / sum).toFixed(4))]));
}
