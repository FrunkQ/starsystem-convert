import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { gzipSync, strToU8, unzipSync, gunzipSync } from 'fflate';
import { open, write, detect, checkSse4 } from '$lib/module';
import { placeOf } from './orbits';
import { hex, sha256 } from './sha256';
import { readCampaign } from './campaign';
import { airOf, seaOf } from './worlds';

// A campaign made for this test and saved by SSE4 itself (kernel 0.1.0, main 14fbd64b, 31 Dec 2026):
// the Solar System with the Earth renamed, retilted and described, Mars withdrawn, a ship in orbit and
// a craft on the ground; three systems SSE4 grew, one of them a star pair. `campaign.positions.json` is
// where that kernel puts each body at the campaign's date, metres from the centre of its orbit (its host with everything nearer in).
const FILE = new Uint8Array(fs.readFileSync('src/lib/sse4/fixtures/campaign.json.gz'));
const KERNEL = JSON.parse(fs.readFileSync('src/lib/sse4/fixtures/campaign.positions.json', 'utf8')) as Record<string, [number, number, number]>;
const AU = 1.495978707e11;
type El = { a_AU: number; e: number; i_deg: number; Omega_deg: number; omega_deg: number; M0_rad: number };
type Node = Record<string, unknown> & { id: string; name: string; parentId: string | null; orbit?: { hostId: string; hostMu: number; n_rad_per_s?: number; frame?: string; elements: El } };
const nodesOf = (i: number) => open('c.json.gz', FILE).read({ system: i }).system.nodes as Node[];
const R = Math.PI / 180;
const place = (e: El) => placeOf({ a_m: e.a_AU * AU, e: e.e, i: e.i_deg * R, node: e.Omega_deg * R, peri: e.omega_deg * R, mean: e.M0_rad });
const off = (p: number[], q: number[]) => Math.hypot(...p.map((x, i) => x - q[i])) / Math.hypot(...q);

describe('a Star System Explorer 4 campaign', () => {
  it('is known by what is in it, zipped or not', () => {
    expect(detect('campaign.json.gz', FILE)).toBe('sse4');
    expect(detect('renamed.txt', FILE)).toBe('sse4');
    expect(detect('campaign.json', gunzipSync(FILE))).toBe('sse4');
    expect(detect('other.json.gz', gzipSync(strToU8('{"nodes":[]}')))).toBeNull();
  });

  it('lists the systems in it', () => {
    const o = open('c.json.gz', FILE);
    expect(o.subtitle).toBe('campaign "Converter test", 4 systems');
    expect(o.systems.map((s) => s.name)).toEqual(['System 1', 'System 2', 'System 3', 'Solar System']);
  });

  it('brings the edits: a new name, tilt and description, and a planet taken away', () => {
    const nodes = nodesOf(3);
    const earth = nodes.find((n) => n.name === 'Terra Nova')!;
    expect(earth.axial_tilt_deg).toBeCloseTo(0.5 / R, 6);
    expect(earth.description).toBe('A wet world.');
    expect(earth.atmosphere).toMatchObject({ main: 'N2', pressure_bar: 1.014 });
    expect((earth.hydrosphere as { coverage: number }).coverage).toBeCloseTo(0.71, 2);
    expect(nodes.some((n) => n.name === 'Mars')).toBe(false);
    // What Mars held goes round the Sun now, as it does in SSE4.
    expect(nodes.find((n) => n.name === 'Phobos')!.parentId).toBe('star-sun');
    expect(nodes.find((n) => n.name === 'Moon')!.orbit!.frame).toBe('ecliptic');
  });

  it('puts every body where the kernel does', () => {
    const seen: string[] = [];
    for (const [i, sys] of [[1, 'sys:2'], [2, 'sys:3'], [3, 'sys:sol']] as const) {
      const byId = new Map(nodesOf(i).map((n) => [n.id, n]));
      for (const [address, at] of Object.entries(KERNEL)) {
        if (!address.includes(`/${sys}/`)) continue;
        // Two bodies here end in `body:0`; the second of them is given a number.
        const id = address.endsWith('/star:1/body:0') ? 'body-0-2' : address.slice(address.lastIndexOf('/') + 1).replace(':', '-');
        const n = byId.get(id);
        if (!n?.orbit || !Math.hypot(...at) || n.roleHint === 'star') continue;
        // The Moon is on a mean orbit here, so it may be a few degrees out; the rest are on their own.
        expect(off(place(n.orbit.elements), at), address).toBeLessThan(n.name === 'Moon' ? 0.12 : 0.004);
        seen.push(address);
      }
    }
    expect(seen.length).toBeGreaterThan(50);
  });

  it('gives a pair of stars a shared centre, each on its own side of it', () => {
    const nodes = nodesOf(2);
    const pair = nodes.find((n) => n.kind === 'barycenter')!;
    const [a, b] = (pair.memberIds as string[]).map((id) => nodes.find((n) => n.id === id)!);
    const [p, q] = [place(a.orbit!.elements), place(b.orbit!.elements)];
    // Their balance point is the centre, and the line between them is the kernel's.
    expect(Math.hypot(...p.map((x, i) => x * (a.massKg as number) + q[i] * (b.massKg as number))) / (Math.hypot(...p) * (a.massKg as number))).toBeLessThan(0.01);
    expect(off(q.map((x, i) => x - p[i]), KERNEL['u:t/sys:3/star:1'])).toBeLessThan(0.001);
    expect(a.orbit!.n_rad_per_s).toBe(b.orbit!.n_rad_per_s);
  });

  it('sends ships as coloured models, in a zip Star System Explorer 3 opens', () => {
    const o = open('c.json.gz', FILE).read({ system: 3 });
    const { file } = write(o.system, 'sse');
    expect(file.fileName).toBe('Solar_System.sse.zip');
    const zip = unzipSync(file.bytes!);
    const doc = JSON.parse(new TextDecoder().decode(zip['system.json']));
    expect(Object.keys(doc)[0]).toBe('bundleFormat');
    expect(doc.models).toBeUndefined();
    const craft = (doc.nodes as Node[]).filter((n) => n.kind === 'construct');
    expect(craft.map((n) => [n.name, n.roleHint, n.placement])).toEqual([['Dawn', 'ship', 'Low Orbit'], ['Dusk', 'station', 'Surface']]);
    expect(craft[1].surface_anchor).toEqual({ latDeg: 51.5, lonDeg: -0.1 });
    for (const n of craft) {
      const { hash, triangles } = n.model as { hash: string; triangles: number };
      const glb = zip[`assets/models/${hash}.glb`];
      expect(createHash('sha256').update(glb).digest('hex')).toBe(hash);
      expect(doc.modelMeta[hash]).toBeTruthy();
      expect(triangles).toBeLessThanOrEqual(30_000);
      expect(new TextDecoder().decode(glb.subarray(0, 4))).toBe('glTF');
      const v = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
      const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + v.getUint32(12, true))));
      expect(new Set(json.materials.map((m: { pbrMetallicRoughness: unknown }) => JSON.stringify(m.pbrMetallicRoughness))).size).toBeGreaterThan(1);
    }
    // The other two programs take the system and say the models stayed.
    expect(write(o.system, 'spaceengine').losses.join(' ')).toMatch(/models/);
    expect(write(open('c.json.gz', FILE).read({ system: 0 }).system, 'sse').file.text).toBeTruthy();
  });

  it('parks a ship in flight, docks one with its carrier, leaves out one between the stars, and keeps secrets', () => {
    // The same campaign with its flight logs and one viewing rule changed, as if the GM had done it.
    const convertWith = (state: { kind: string } & Record<string, unknown>) => {
      const bytes = FILE.slice();
      const c = readCampaign(bytes);
      const dawn = Object.keys(c.facts).find((a) => a.endsWith('/ship:1'))!;
      const log = c.flights.get(dawn)!;
      c.flights.set(dawn, [...log, { from_s: Number(c.nowS) - 1000, state }]);
      c.facts['u:t/sys:sol/body:venus']['observe.view'] = 'gm-only';
      const r = open('c.json.gz', bytes).read({ system: 3 });
      return { nodes: r.system.nodes as Node[], report: r.report };
    };
    const flying = convertWith({ kind: 'coast' });
    expect(flying.nodes.find((n) => n.name === 'Dawn')).toMatchObject({ placement: 'Low Orbit', parentId: 'body-earth' });
    expect(flying.report.assumptions.join(' ')).toMatch(/parked at the last world they were at: Dawn/);
    expect(flying.nodes.find((n) => n.name === 'Venus')!.object_playerhidden).toBe(true);
    expect(flying.nodes.find((n) => n.name === 'Saturn')!.object_playerhidden).toBeUndefined();

    const docked = convertWith({ kind: 'docked', to: 'Dusk' });
    expect(docked.nodes.find((n) => n.name === 'Dawn')).toMatchObject({ placement: 'Surface', notes: 'Docked at Dusk.' });

    const away = convertWith({ kind: 'between_stars' });
    expect(away.nodes.some((n) => n.name === 'Dawn')).toBe(false);
    expect(away.report.skipped).toContainEqual({ name: 'Dawn', reason: expect.stringMatching(/between the stars/) });
  });

  it('says in plain words what stayed behind', () => {
    const { report } = open('c.json.gz', FILE).read({ system: 3 });
    const left = report.skipped.map((s) => s.name);
    expect(left).toContain('Oort cloud');
    expect(left).toContain('Mass of Dawn, Dusk');
    expect(left).toContain('Star systems nobody has opened, and the galaxy');
    // No raw fact names.
    expect(left.filter((x) => /^[a-z_]+\.[a-z_.]+/.test(x))).toEqual([]);
  });

  it('goes to SSE4 again: its own importer counts the same bodies', async () => {
    const { system, report } = open('c.json.gz', FILE).read({ system: 1 });
    expect((await checkSse4(system)).counts.bodies).toBe(report.counts.stars + report.counts.planets);
  });

  it('refuses a newer file in words', () => {
    const doc = JSON.parse(new TextDecoder().decode(gunzipSync(FILE)));
    expect(() => open('n.json', strToU8(JSON.stringify({ ...doc, schema: 'sse.campaign-save/9' })))).toThrow(/newer/i);
  });
});

describe('the pieces', () => {
  it('sha256 agrees with the platform', () => {
    for (const n of [0, 1, 55, 56, 63, 64, 65, 1000]) {
      const b = Uint8Array.from({ length: n }, (_, i) => i * 7);
      expect(hex(sha256(b))).toBe(createHash('sha256').update(b).digest('hex'));
    }
  });

  it('a gas giant reads 1 bar and an airless world nothing', () => {
    expect(airOf({ 'atmosphere.composition.h2': 0.9, 'atmosphere.composition.he': 0.1 }, true, undefined)).toMatchObject({ pressure_bar: 1, main: 'H2' });
    expect(airOf({}, false, undefined)).toBeNull();
  });

  it('a sea stops where its own weight freezes it, and a dry world has none', () => {
    const f = { 'body.radius': 1.09e7, 'body.mass': 1.94e25, 'hydrosphere.water_mass': 8e24 };
    expect(seaOf(f, undefined)!.hydrosphere.coverage).toBe(1);
    expect(seaOf(f, undefined)!.hydrosphere.depth_m).toBeLessThan(250_000);
    expect(seaOf({ ...f, 'hydrosphere.water_mass': 0 }, undefined)).toBeNull();
  });
});
