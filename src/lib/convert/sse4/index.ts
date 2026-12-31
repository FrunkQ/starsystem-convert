// READING STAR SYSTEM EXPLORER 4, so a V4 file can go anywhere the other formats go, Star System
// Explorer 3 included.
//
// TWO FILES ARE READ. The one people have is the campaign SSE4 downloads (`sse.campaign-save/2`,
// usually `.json.gz`; see campaign.ts for how it is opened). The other is one system as SSE4's kernel
// resolved it (`sse.system-export/1`, or a bare `resolved_system` reply), which other StarSystemX
// sites can hand over:
//
//   { "format": "sse.system-export/1", "kernel": { "kernel_version": "…" }, "resolved": { … } }
//
// Either way it comes down to facts on addresses, in SI units and radians, and what follows is one
// translation of those into the pivot every conversion passes through, a V3 system.
//
// WHAT COMES OUT. Each SSE4 fact either has a V3 field, or restores a V3 field SSE4 kept as
// `v3.<name>` from an earlier V3 import (so a V3 system that went to SSE4 and back comes home nearly
// as it left), or is listed as left behind with the reason. SSE4's own values win over a kept
// `v3.*` copy where both exist, because the SSE4 value is the newer one.
import type { System } from '$lib/vendor/types';
import { resolveImportedStarClass } from '$lib/vendor/starClass';
import { toBase64 } from './base64';
import {
  hostOf, looksLikeCampaign, nameOf, num, parentAddress, PRESENT_S, readCampaign, str, tail,
  type Campaign, type Facts, type FlightPiece, type Row
} from './campaign';
import { G, orbitAt, type Elements } from './orbits';
import { modelOf, recipeOf } from './ships';
import { airOf, deepEnvelope, makeupOf, seaOf } from './worlds';

export { isGzip, looksLikeCampaign, textOf } from './campaign';

export const SSE4_EXPORT_FORMAT = 'sse.system-export/1';

const AU_M = 1.495978707e11;
const SECONDS_PER_GYR = 3.15576e16; // Julian years, the kernel's year
const L_SUN_W = 3.828e26;
const DEG = 180 / Math.PI;
/** J2000.0 (12:00 Terrestrial Time, 1 January 2000) in milliseconds since 1970. */
const J2000_MS = 946727935816;

/** True when the text is one resolved SSE4 system (or a bare resolved_system reply), from its head alone. */
export function looksLikeSse4(head: string): boolean {
  return /"format"\s*:\s*"sse\.system-export\/1"/.test(head) || /"type"\s*:\s*"system_resolved"/.test(head) || looksLikeCampaign(head);
}

interface Resolved { type?: string; system: string; facts: Facts }

/** One resolved system dressed as a campaign that holds nothing else, so there is one translation. */
function readExport(text: string): { campaign: Campaign; kernelVersion: string | null } {
  const doc = JSON.parse(text) as { format?: string; type?: string; kernel?: { kernel_version?: string }; resolved?: Resolved } & Resolved;
  const resolved = doc.format === SSE4_EXPORT_FORMAT ? doc.resolved : doc.type === 'system_resolved' ? doc : undefined;
  if (!resolved?.facts || typeof resolved.system !== 'string') {
    throw new Error('it is not a Star System Explorer 4 file');
  }
  return {
    campaign: {
      title: '', seed: null, nowS: PRESENT_S, facts: resolved.facts, designs: new Map(), flights: new Map(), notes: new Map(),
      packs: [], beside: [], systems: [{ address: resolved.system, name: nameOf(resolved.facts[resolved.system]) ?? 'System 1' }]
    },
    kernelVersion: doc.kernel?.kernel_version ?? null
  };
}

export interface Sse4File {
  /** A line about the file as a whole. */
  subtitle: string;
  systems: { name: string }[];
  read(index: number): Sse4Read;
}

export interface Sse4Read {
  system: System;
  assumptions: string[];
  skipped: { name: string; reason: string }[];
}

const opened = new WeakMap<Uint8Array, Sse4File>();

/** Open either kind of SSE4 file. `text` is the file's text, unzipped. */
export function openSse4(bytes: Uint8Array, text: () => string): Sse4File {
  const had = opened.get(bytes);
  if (had) return had;
  const body = text();
  let file: Sse4File;
  if (looksLikeCampaign(body.slice(0, 4096))) {
    const c = readCampaign(bytes);
    if (!c.systems.length) {
      throw new Error('the campaign has no star system in it yet. Open or keep one in Star System Explorer 4, then download the campaign again');
    }
    const n = c.systems.length;
    file = { subtitle: `campaign${c.title ? ` "${c.title}"` : ''}, ${n} system${n === 1 ? '' : 's'}`, systems: c.systems.map((s) => ({ name: s.name })), read: memo((i) => convert(c, i, null, true)) };
  } else {
    const { campaign, kernelVersion } = readExport(body);
    file = { subtitle: kernelVersion ? `kernel ${kernelVersion}` : '', systems: campaign.systems.map((s) => ({ name: s.name })), read: memo((i) => convert(campaign, i, kernelVersion, false)) };
  }
  opened.set(bytes, file);
  return file;
}

function memo(f: (i: number) => Sse4Read): (i: number) => Sse4Read {
  const kept = new Map<number, Sse4Read>();
  return (i) => {
    const r = kept.get(i) ?? f(i);
    kept.set(i, r);
    return structuredClone(r);
  };
}

const CRAFT = /^(ship|station|vehicle|site|construct|craft):/;
const PLACED = /^(star|body|belt|bary):/;
const isCraft = (a: string, f: Row) => CRAFT.test(tail(a)) || f['tag.construct'] === true || f['v3.kind'] === 'construct';

/** A V3 role from SSE4's kind, its address and what it orbits. */
function roleFor(addr: string, f: Row, hostRole: string | undefined): string {
  if (isCraft(addr, f)) return /^(ship|vehicle|craft):/.test(tail(addr)) || f['tag.ship'] === true ? 'ship' : (str(f['v3.roleHint']) ?? 'station');
  if (/^baryc/.test(str(f['body.kind']) ?? '') || f['v3.kind'] === 'barycenter') return 'barycenter';
  const v3 = str(f['v3.roleHint']);
  if (v3) return v3;
  const kind = str(f['body.kind']);
  if (kind === 'star' || (!kind && (tail(addr).startsWith('star:') || f['star.phase'] !== undefined))) return 'star';
  if (kind === 'belt' || kind === 'ring') return kind;
  // By what it goes round, not by what it was: a moon whose planet was taken away is a small planet.
  return hostRole && hostRole !== 'star' && hostRole !== 'barycenter' ? 'moon' : 'planet';
}

/** V3 fields a kept copy must not bring back: links by old id, and what V3 works out again. */
const NOT_RESTORED = /^(node\.|orbit\.|parentId$|ui_parentId$|memberIds$|id$|name$|kind$|roleHint$|model$|attachedTo$|flight_|vector_|scheduled_|draft_|autopilot$|circumbinary$)/;

/** Facts that arrive in V3 under another name, or that only keep SSE4's own books. */
const CARRIED = new RegExp('^(' + [
  'name', 'name\\..*', 'names\\..*', 'parent', 'orbit\\..*', 'description', 'description\\.notes', 'body\\.(kind|mass|radius|radius_inner|radius_outer|obliquity|axial_tilt|rotation_period|oceans|solid_radius|light_source|albedo|albedo_geometric)',
  'star\\.(effective_temperature|luminosity|spectral_.*|luminosity_class|class_.*|slot_of|authored_over|initial_mass|birth.*|mass_msun|companions|drawn|description)',
  'atmosphere\\.(surface_pressure|main|composition\\..*|h2_envelope_fraction)', 'hydrosphere\\.water_mass', 'sea\\..*', 'interior\\.(core|water)_mass_fraction', 'makeup\\..*',
  'belt\\.shape', 'system\\.(age|birth|position_map_units|pipeline|star_slot.*|frame\\..*)', 'time\\..*', 'map\\..*', 'import\\..*', 'v3\\..*', 'held\\..*', 'tag\\..*', 'observe\\..*',
  'template\\..*', 'construct\\.(design|crew|crew_max|mass|length|cargo_capacity|source|retired|state|nav_ship|radius)', 'withdrawn', 'campaign\\..*'
].join('|') + ')$');

/** What stays behind, in words, by the start of the fact's name. First match wins. */
const LEFT: [RegExp, string, string][] = [
  [/^(interior|magnetic|field|early)\.|^body\.(magnetic|surface_magnetic|surface_field|moment|j2|bulk|escape|surface_gravity|meteoroid|roche|thermal)/, 'Magnetic fields, interiors and other worked-out figures', 'the receiving program works out its own'],
  [/^spin\./, 'Tidal locking and spin models', 'the receiving program works out its own'],
  [/^(planet|climate|atmosphere)\./, 'Surface temperatures and climate', 'the receiving program works out its own'],
  [/^star\./, 'Star life stage and make-up', 'no place for it in other programs'],
  [/^ring\./, 'How thick each ring is', 'no place for it in other programs'],
  [/^(surface|ground|terrain|weather|place|feature)\./, 'Weather, terrain and places on the ground', 'Star System Explorer 4 only'],
  [/^life\./, 'Life', 'Star System Explorer 4 only'],
  [/^system\./, 'How the system formed', 'Star System Explorer 4 only'],
  [/^(fuel|engine|drive|port|mount|cargo|construct)\./, 'Engine, fuel, docking and fitting-out figures on ships', 'not carried by this tool yet']
];

const EVERYONE_HIDDEN = (f: Row) => Object.entries(f).some(([k, v]) => /^observe\.view(\.|$)/.test(k) && !k.endsWith('.default') && v === 'gm-only');

const round = (x: number, places: number) => Number(x.toPrecision(places));

function convert(c: Campaign, index: number, kernelVersion: string | null, whole: boolean): Sse4Read {
  const chosen = c.systems[index];
  if (!chosen) throw new Error('that system is not in the file');
  const { facts } = c;
  const sysAddr = chosen.address;
  const sysFacts = facts[sysAddr] ?? {};
  const inSystem = (a: string) => a.startsWith(sysAddr + '/');
  const left = new Map<string, { reason: string; on: Set<string> }>();
  const leave = (name: string, reason: string, on = '') => {
    const e = left.get(name) ?? { reason, on: new Set<string>() };
    if (on) e.on.add(on);
    left.set(name, e);
  };
  const assumptions: string[] = [];

  // --- who is here -------------------------------------------------------------------------------
  const placed = Object.keys(facts).filter((a) => inSystem(a) && PLACED.test(tail(a)) && !isCraft(a, facts[a]) && roleFor(a, facts[a], undefined) !== 'barycenter');
  // An Oort cloud reaches a thousand times further than the last planet. SSE3 opens a system zoomed out
  // to fit everything in it, so one of these leaves the rest a single dot; it stays behind, and is named.
  const reach = placed.filter((a) => facts[a]['body.kind'] !== 'belt').reduce((m, a) => Math.max(m, num(facts[a]['orbit.semi_major_axis']) ?? 0), 0);
  const cloud = (a: string) => {
    const r = facts[a]['body.kind'] === 'belt' ? num(facts[a]['body.radius_outer']) ?? 0 : 0;
    return r > 1000 * AU_M && r > 20 * reach;
  };
  const clouds = placed.filter(cloud);
  const bodies = placed.filter((a) => !cloud(a));
  const here = new Set(bodies);
  const byName = new Map(bodies.map((a) => [(nameOf(facts[a]) ?? '').toLowerCase(), a]));
  const mainStar = bodies.filter((a) => roleFor(a, facts[a], undefined) === 'star')
    .sort((a, b) => (num(facts[b]['body.mass']) ?? 0) - (num(facts[a]['body.mass']) ?? 0))[0];
  /** A flight log names what it is at by address, by name, or as `star`. */
  const placeCalled = (said: unknown): string | null => {
    const s = str(said);
    if (!s) return null;
    if (here.has(s)) return s;
    return byName.get(s.toLowerCase()) ?? (s.toLowerCase() === 'star' ? mainStar ?? null : null);
  };
  const logs = new Map<string, FlightPiece | null>();
  const now = Number(c.nowS);
  const pieceNow = (a: string): FlightPiece | null => {
    const had = logs.get(a);
    if (had !== undefined) return had;
    const all = c.flights.get(a) ?? [];
    // The last one written of those that began latest: a later entry replaces what it overlaps.
    let best: FlightPiece | null = null;
    for (const p of all) if (p.from_s <= now && (!best || p.from_s >= best.from_s)) best = p;
    best ??= all[0] ?? null;
    logs.set(a, best);
    return best;
  };
  const craft = Object.keys(facts).filter((a) => {
    if (!isCraft(a, facts[a])) return false;
    const s = pieceNow(a)?.state;
    const at = str(s?.around) ?? str(s?.body);
    // A ship that has flown to another system keeps the address it was made under.
    if (at?.includes('/') && facts[at]) return here.has(at);
    return inSystem(a);
  });

  // Ids: the V3 id SSE4 kept, else the address's last segment, made unique.
  const ids = new Map<string, string>();
  const used = new Set<string>();
  const newId = (want: string) => {
    let id = want;
    for (let n = 2; used.has(id); n++) id = `${want}-${n}`;
    used.add(id);
    return id;
  };
  const wanted = (a: string) => str(facts[a]['import.v3.id']) ?? str(facts[a]['v3.id']) ?? tail(a).replace(/[^\w.-]+/g, '-');
  for (const a of [...bodies, ...craft]) ids.set(a, newId(wanted(a)));

  const host = (a: string): string | null => {
    let h = hostOf(a, facts[a]);
    for (let i = 0; h && i < 64; i++) {
      if (here.has(h)) return h;
      if (h === sysAddr) return null;
      h = facts[h] ? hostOf(h, facts[h]) : parentAddress(h);
    }
    return null;
  };
  const hosts = new Map(bodies.map((a) => [a, host(a)]));
  const roles = new Map<string, string>();
  const roleOf = (a: string, depth = 0): string => {
    const known = roles.get(a);
    if (known) return known;
    const h = hosts.get(a);
    const r = roleFor(a, facts[a], h && depth < 32 ? roleOf(h, depth + 1) : undefined);
    roles.set(a, r);
    return r;
  };

  // --- what pulls on what ------------------------------------------------------------------------
  // SSE4 moves each body about the centre of everything inside its orbit, so its pull is its host's
  // mass, its own, and every sibling's nearer in, each with its own moons.
  const children = new Map<string, string[]>();
  for (const a of bodies) { const h = hosts.get(a); if (h) children.set(h, [...(children.get(h) ?? []), a]); }
  const massOf = (a: string) => num(facts[a]['body.mass']) ?? 0;
  const sma = (a: string) => num(facts[a]['orbit.semi_major_axis']) ?? Infinity;
  const totals = new Map<string, number>();
  const total = (a: string, depth = 0): number => {
    const had = totals.get(a);
    if (had !== undefined) return had;
    const t = massOf(a) + (depth < 32 ? (children.get(a) ?? []).reduce((s, x) => s + total(x, depth + 1), 0) : 0);
    totals.set(a, t);
    return t;
  };
  const pull = (a: string, h: string) => {
    const r = sma(a);
    // Added up from the host in the file's order, as the kernel does: an orbit is carried over 4e17
    // seconds, so a difference in the last digit of the pull moves an inner moon by half a degree.
    return G * (children.get(h) ?? []).reduce((s, x) => (x === a || sma(x) <= r ? s + total(x) : s), massOf(h));
  };

  const ctx = {
    nowS: c.nowS, presentS: PRESENT_S, seed: c.seed,
    j2000S: PRESENT_S + BigInt(Math.round(bodies.reduce<number>((v, a) => num(facts[a]['time.j2000_from_present']) ?? v, 0)))
  };
  // An orbit that came from V3 keeps V3's own date (SSE4 stores it as seconds since 1970).
  const fromV3 = (f: Row) => str(f['import.v3.id'] ?? f['v3.id']) !== undefined && Math.abs(num(f['orbit.epoch']) ?? Infinity) < 1e13;
  const nowMs = J2000_MS + Number(c.nowS - ctx.j2000S) * 1000;
  const cameFromV3 = bodies.some((a) => fromV3(facts[a]) || facts[a]['orbit.epoch_v3_ms'] !== undefined);
  const epochMs = (cameFromV3 ? num(sysFacts['v3.epochT0']) : undefined) ?? (Math.abs(nowMs) < 8.64e15 ? nowMs : J2000_MS);

  const drawn: string[] = [];
  const measured: string[] = [];
  const keplers = new Map<string, { el: Elements; mu: number; t0: number }>();
  for (const a of bodies) {
    const h = hosts.get(a);
    const f = facts[a];
    if (!h || num(f['orbit.semi_major_axis']) === undefined) continue;
    const mu = pull(a, h);
    const v3ms = num(f['orbit.epoch_v3_ms']) ?? (fromV3(f) ? num(f['orbit.epoch'])! * 1000 : undefined);
    const r = orbitAt(a, v3ms !== undefined ? { ...f, 'orbit.epoch': c.nowS } : f, mu, ctx);
    if (!r) continue;
    if (r.from === 'unknown') drawn.push(a);
    if (r.from === 'measured') measured.push(a);
    keplers.set(a, { el: r.el, mu, t0: v3ms ?? epochMs });
  }

  const nodes: Record<string, unknown>[] = [];
  const kepler = (el: Elements, turnPeri = 0) => ({
    a_AU: el.a_m / AU_M, e: el.e, i_deg: el.i * DEG,
    Omega_deg: el.node * DEG, omega_deg: el.peri * DEG + turnPeri, M0_rad: el.mean
  });

  // --- pairs of stars ----------------------------------------------------------------------------
  // SSE4 hangs a companion star from its primary and has no barycentre. V3 needs one: both stars
  // circle it, and so does everything further out than the pair.
  const parentNode = new Map<string, string>();
  for (const a of bodies) { const h = hosts.get(a); if (h) parentNode.set(a, ids.get(h)!); }
  const pairOrbit = new Map<string, Record<string, unknown>>();
  let pairs = 0;
  for (const primary of bodies) {
    if (roleOf(primary) !== 'star') continue;
    const kids = children.get(primary) ?? [];
    const companions = kids.filter((k) => roleOf(k) === 'star' && keplers.has(k)).sort((x, y) => sma(x) - sma(y));
    let inner = primary; // the address, or the id of the pair so far
    let innerName = nameOf(facts[primary]) ?? 'Star 1';
    const outerParent = parentNode.get(primary) ?? null;
    companions.forEach((s, i) => {
      const { el, mu, t0 } = keplers.get(s)!;
      const id = newId(`pair-${ids.get(primary)}${i ? `-${i + 1}` : ''}`);
      const all = mu / G;
      const share = total(s) / all;
      const rate = Math.sqrt(mu / el.a_m ** 3);
      const about = (part: number, turned: number) => ({
        hostId: id, hostMu: mu, t0, n_rad_per_s: rate,
        elements: { ...kepler(el, turned), a_AU: (el.a_m * part) / AU_M }
      });
      const innerId = i ? inner : ids.get(primary)!;
      const was = nodes.find((n) => n.id === innerId);
      if (i && was) { was.parentId = id; was.orbit = about(share, 180); }
      else { parentNode.set(primary, id); pairOrbit.set(primary, about(share, 180)); }
      parentNode.set(s, id);
      pairOrbit.set(s, about(1 - share, 0));
      const next = companions[i + 1];
      for (const k of kids) {
        if (roleOf(k) !== 'star' && middle(facts[k]) > el.a_m && (!next || middle(facts[k]) <= sma(next))) parentNode.set(k, id);
      }
      innerName = `${innerName} and ${nameOf(facts[s]) ?? `Star ${i + 2}`}`;
      nodes.push({ id, name: innerName, kind: 'barycenter', parentId: outerParent, memberIds: [innerId, ids.get(s)], effectiveMassKg: all, tags: [{ key: 'barycenter/auto' }] });
      inner = id;
      pairs++;
    });
    // A pair that itself goes round another star takes over that orbit.
    if (companions.length && outerParent) {
      const top = nodes.find((n) => n.id === inner)!;
      if (keplers.has(primary)) top.orbit = plainOrbit(keplers.get(primary)!, outerParent, 0);
    }
  }

  function plainOrbit(k: { el: Elements; mu: number; t0: number }, hostId: string, turned: number) {
    return { hostId, hostMu: k.mu, t0: k.t0, elements: kepler(k.el, turned) };
  }

  // --- the bodies --------------------------------------------------------------------------------
  const counters: Record<string, number> = {};
  let unnamed = false;
  let seas = 0;
  let hidden = 0;
  const common = (a: string, f: Row, role: string) => {
    const node: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(f)) if (k.startsWith('v3.') && !NOT_RESTORED.test(k.slice(3))) node[k.slice(3)] = v;
    counters[role] = (counters[role] ?? 0) + 1;
    const name = nameOf(f);
    if (!name) unnamed = true;
    node.id = ids.get(a);
    node.name = name ?? `${role[0].toUpperCase()}${role.slice(1)} ${counters[role]}`;
    node.tags = Array.isArray(node.tags) ? node.tags : Object.entries(f)
      .filter(([k, v]) => k.startsWith('tag.') && v === true && !/^tag\.(construct|ship|station|vehicle|site|craft|declared)(\.|$)/.test(k))
      .map(([k]) => ({ key: k.slice(4), origin: 'authored' }));
    const about = str(f.description);
    if (about) node.description = about;
    const more = str(f['description.notes']);
    if (more) node.notes = more;
    const gm = c.notes.get(a);
    if (gm) node.gmNotes = [str(node.gmNotes), ...gm].filter(Boolean).join('\n\n');
    // What the GM keeps from players stays kept from them, and so does everything under it.
    for (let at: string | null = a, i = 0; at && i < 64; at = hostOf(at, facts[at]), i++) {
      if (facts[at] && EVERYONE_HIDDEN(facts[at])) { node.object_playerhidden = true; hidden++; break; }
    }
    if (Object.entries(f).some(([k, v]) => /^observe\.except\..*\.description$/.test(k) && /gm.only/.test(String(v)))) node.description_playerhidden = true;
    return node;
  };

  for (const a of bodies) {
    const f = facts[a];
    const role = roleOf(a);
    const node = common(a, f, role);
    node.kind = 'body';
    node.roleHint = role;
    node.parentId = parentNode.get(a) ?? null;
    node.isNameUserDefined ??= nameOf(f) !== undefined;

    const mass = num(f['body.mass']);
    if (mass !== undefined) node.massKg = mass;
    const r = num(f['body.radius']);
    if (r !== undefined) node.radiusKm = r / 1000;
    const rot = num(f['body.rotation_period']);
    if (rot !== undefined) node.rotation_period_hours = rot / 3600;
    const tilt = num(f['body.obliquity']) ?? num(f['body.axial_tilt']);
    if (tilt !== undefined) node.axial_tilt_deg = round(tilt * DEG, 12);

    if (role === 'star') {
      const teff = num(f['star.effective_temperature']);
      if (teff !== undefined) node.temperatureK = teff;
      const lum = num(f['star.luminosity']);
      if (lum !== undefined) node.radiationOutput = lum / L_SUN_W;
      if (!Array.isArray(node.classes) || !node.classes.length) {
        const phase = str(f['star.phase']) ?? '';
        const remnant = /black hole/i.test(phase) ? 'BH' : /neutron/i.test(phase) ? 'NS' : /white dwarf/i.test(phase) ? 'WD' : undefined;
        const giant = /supergiant/i.test(phase) ? 'I' : /giant/i.test(phase) ? 'III' : undefined;
        const stated = remnant ?? str(f['star.spectral_class'])?.replace(/\s+/g, '') ?? str(f['star.spectral_type'])?.replace(/\s+/g, '');
        let k = resolveImportedStarClass({ stated, temperatureK: teff });
        if (!stated && giant && k.letter) k = resolveImportedStarClass({ stated: `${k.letter}${giant}` });
        node.classes = k.classKey === k.bandKey ? [k.bandKey] : [k.classKey, k.bandKey];
        node.autoClassify = true;
      }
    } else if (role === 'belt' || role === 'ring') {
      const inner = num(f['body.radius_inner']);
      const outer = num(f['body.radius_outer']);
      if (inner !== undefined) node.radiusInnerKm = inner / 1000;
      if (outer !== undefined) node.radiusOuterKm = outer / 1000;
      if (role === 'belt') node.classes ??= ['belt/asteroid'];
    } else {
      const deep = deepEnvelope(f);
      const makeup = makeupOf(f);
      if (makeup) node.makeup = makeup;
      const air = airOf(f, deep, node.atmosphere);
      if (air) node.atmosphere = air; else delete node.atmosphere;
      const sea = deep ? null : seaOf(f, node.hydrosphere);
      if (sea) { node.hydrosphere = sea.hydrosphere; if (sea.guessed) seas++; } else delete node.hydrosphere;
    }
    const pins = pinsOf(f);
    if (pins) node.overrides = { ...(node.overrides as object), ...pins };

    // The orbit.
    const k = keplers.get(a);
    const parentId = node.parentId as string | null;
    if (pairOrbit.has(a)) node.orbit = pairOrbit.get(a);
    else if (k && parentId) {
      const kept = Object.fromEntries(['isRetrogradeOrbit', 'frame'].flatMap((x) => (f[`v3.orbit.${x}`] !== undefined ? [[x, f[`v3.orbit.${x}`]]] : [])));
      node.orbit = { ...kept, ...plainOrbit(k, parentId, 0) };
      const o = node.orbit as Record<string, unknown>;
      if (k.el.i > Math.PI / 2) o.isRetrogradeOrbit = true;
      // Our own Moon keeps to the Earth's orbit, not to its equator, and V3 has a word for that.
      if (str(f['orbit.motion'])?.endsWith('.moon')) o.frame = 'ecliptic';
    } else if ((role === 'belt' || role === 'ring') && parentId && hosts.get(a)) {
      const mid = middle(f);
      if (Number.isFinite(mid)) {
        node.orbit = {
          hostId: parentId, hostMu: G * total(hosts.get(a)!), t0: epochMs,
          elements: { a_AU: mid / AU_M, e: num(f['orbit.eccentricity']) ?? 0, i_deg: (num(f['orbit.inclination']) ?? 0) * DEG, Omega_deg: 0, omega_deg: 0, M0_rad: 0 }
        };
      }
    }
    account(f, String(node.name));
    nodes.push(node);
  }

  function account(f: Row, on: string) {
    for (const k of Object.keys(f)) {
      if (CARRIED.test(k)) continue;
      const w = LEFT.find(([re]) => re.test(k));
      if (w) leave(w[1], w[2], on); else leave(k, 'no field for it here', on);
    }
  }

  // --- ships and stations ------------------------------------------------------------------------
  const models: Record<string, { b64: string; meta: Record<string, unknown> }> = {};
  const parked: string[] = [];
  const noShape = new Map<string, string[]>();
  const between: string[] = [];
  const partial: string[] = [];
  const massless: string[] = [];
  for (const a of craft) {
    const f = facts[a];
    const role = roleOf(a);
    const node = common(a, f, role);
    const name = String(node.name);
    const at = whereIs(a);
    if (!at) { between.push(name); continue; }
    if (at.parked) parked.push(name);
    if (at.docked) node.notes = [str(node.notes), `Docked at ${at.docked}.`].filter(Boolean).join('\n\n');
    node.kind = 'construct';
    node.roleHint = role;
    node.IsTemplate = false;
    node.icon_type ??= role === 'ship' ? 'triangle' : 'square';
    node.icon_color ??= '#cfd8e3';
    node.parentId = ids.get(at.host);
    node.placement = at.placement;
    if (at.anchor) node.surface_anchor = at.anchor;
    const day = num(facts[at.host]['body.rotation_period']);
    node.orbit = {
      hostId: ids.get(at.host), hostMu: G * massOf(at.host), t0: epochMs, elements: kepler(at.el),
      ...(at.placement === 'Surface' && day ? { n_rad_per_s: (2 * Math.PI) / Math.abs(day) } : {})
    };

    const physical: Record<string, unknown> = { ...(node.physical_parameters as object) };
    const mass = num(f['construct.mass']) ?? num(f['body.mass']);
    if (mass !== undefined) physical.massKg = mass; else massless.push(name);
    const cargo = num(f['construct.cargo_capacity']);
    if (cargo !== undefined) physical.cargoCapacity_tonnes = cargo / 1000;
    let crew = num(f['construct.crew']);
    const most = num(f['construct.crew_max']);

    const got = recipeOf(f['construct.design'], c);
    let model = null;
    if ('recipe' in got) {
      try { model = modelOf(name, got.recipe, c.packs); } catch { /* said below: it could not be drawn */ }
      crew ??= num(got.recipe.crew);
    }
    if (model) {
      const meta = {
        hash: model.hash, name: `${name}.glb`, sourceFormat: 'glb', triangles: model.triangles, bytes: model.bytes.length, hadMaterials: true,
        title: name, credit: 'Built in Star System Explorer 4', custom: true
      };
      models[model.hash] ??= { b64: toBase64(model.bytes), meta };
      node.model = meta;
      physical.dimensionsM = model.size_m.map((x) => round(x, 4));
      if (model.missing.length) partial.push(name);
    } else {
      const long = num(f['construct.length']);
      if (long !== undefined) physical.dimensionsM ??= [long, long, long];
      const why = 'why' in got ? got.why : 'broken';
      noShape.set(why, [...(noShape.get(why) ?? []), name]);
    }
    if (Object.keys(physical).length) node.physical_parameters = physical;
    if (crew !== undefined || most !== undefined) node.crew = { current: crew ?? 0, max: most ?? crew ?? 0 };
    account(f, name);
    nodes.push(node);
  }

  interface Where { host: string; placement: string; el: Elements; anchor?: { latDeg: number; lonDeg: number }; parked?: boolean; docked?: string }

  /** Where a craft is at the campaign's date; null when it is in no system here. */
  function whereIs(a: string, depth = 0): Where | null {
    const f = facts[a];
    const p = pieceNow(a);
    const s = p?.state;
    const low = (h: string): Elements => {
      const r = num(facts[h]['body.radius']) ?? 1e6;
      return { a_m: roleOf(h) === 'star' ? AU_M : r + Math.max(4e5, 0.05 * r), e: 0, i: 0, node: 0, peri: 0, mean: 0 };
    };
    const parkedAt = (h: string | null): Where | null =>
      h ? { host: h, placement: roleOf(h) === 'star' ? 'AU Distance' : 'Low Orbit', el: low(h), parked: true } : null;
    const onGround = (h: string | null, lat: unknown, lon: unknown): Where | null => !h ? null : {
      host: h, placement: 'Surface', el: { a_m: num(facts[h]['body.radius']) ?? 1e6, e: 0, i: 0, node: 0, peri: 0, mean: 0 },
      anchor: { latDeg: num(lat) ?? 0, lonDeg: num(lon) ?? 0 }
    };
    if (s?.kind === 'orbit') {
      const h = placeCalled(s.around);
      const e = s.elements as Record<string, unknown> | undefined;
      const a_m = num(e?.a_m), ecc = num(e?.e) ?? 0;
      if (h && e && a_m && a_m > 0 && ecc < 1) {
        const [nodeDeg, varpi] = [num(e.node_deg) ?? 0, num(e.varpi_deg)];
        const peri = num(e.peri_deg) ?? (varpi ?? nodeDeg) - nodeDeg;
        const m0 = num(e.m0_deg) ?? (num(e.mean_longitude_deg) ?? nodeDeg + peri) - nodeDeg - peri;
        // The log's own elements hold where its epoch says; carry them to the campaign's date.
        const moved = orbitAt(a, {
          'orbit.semi_major_axis': a_m, 'orbit.eccentricity': ecc, 'orbit.inclination': (num(e.i_deg) ?? 0) / DEG,
          'orbit.ascending_node': nodeDeg / DEG, 'orbit.argument_of_periapsis': peri / DEG,
          'orbit.mean_anomaly_at_epoch': m0 / DEG, 'orbit.epoch': num(e.epoch_s) ?? 0
        }, G * massOf(h), ctx);
        if (moved) return { host: h, placement: band(h, a_m), el: moved.el };
      }
      return parkedAt(h ?? hostNear(a));
    }
    if (s?.kind === 'landed') return onGround(placeCalled(s.body), s.lat_deg, s.lon_deg) ?? parkedAt(hostNear(a));
    if (s?.kind === 'aloft') { const w = parkedAt(placeCalled(s.body)); return w ?? parkedAt(hostNear(a)); }
    if (s?.kind === 'hop') { const w = onGround(placeCalled(s.body), s.lat_deg, s.lon_deg); return w && { ...w, parked: true }; }
    if ((s?.kind === 'docked' || s?.kind === 'mounted') && depth < 8) {
      const to = str(s.to) ?? '';
      const other = craft.find((x) => x === to || nameOf(facts[x])?.toLowerCase() === to.toLowerCase());
      const w = other ? whereIs(other, depth + 1) : null;
      if (w) return { ...w, docked: nameOf(facts[other!]) ?? 'another craft' };
    }
    if (s?.kind === 'gone' || s?.kind === 'between_stars' || s?.kind === 'adrift') return null;
    if (s) return parkedAt(hostNear(a)); // on its way somewhere

    // No log: figures of its own, else simply round what it belongs to.
    const h = hostNear(a);
    if (!h) return null;
    if (str(f['v3.placement']) === 'Surface') {
      const at = f['v3.surface_anchor'] as Record<string, unknown> | undefined;
      return onGround(h, at?.latDeg, at?.lonDeg);
    }
    const r = orbitAt(a, fromV3(f) || f['orbit.epoch_v3_ms'] !== undefined ? { ...f, 'orbit.epoch': c.nowS } : f, G * massOf(h), ctx);
    if (r) return { host: h, placement: str(f['v3.placement']) ?? band(h, num(f['orbit.semi_major_axis'])!), el: r.el };
    const w = parkedAt(h)!;
    return { ...w, parked: false };
  }

  function hostNear(a: string): string | null {
    // The last world its log puts it at, else what its address sits under.
    const past = (c.flights.get(a) ?? []).filter((p) => p.from_s <= now).sort((x, y) => y.from_s - x.from_s);
    for (const p of past) { const h = placeCalled(p.state.around ?? p.state.body); if (h) return h; }
    return host(a) ?? mainStar ?? null;
  }

  function band(h: string, a_m: number): string {
    if (roleOf(h) === 'star') return 'AU Distance';
    const r = num(facts[h]['body.radius']) ?? 0;
    return a_m - r < 0.35 * r ? 'Low Orbit' : a_m - r < 5 * r ? 'Medium Orbit' : 'High Orbit';
  }

  // --- the system itself -------------------------------------------------------------------------
  const system: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(sysFacts)) if (k.startsWith('v3.') && !NOT_RESTORED.test(k.slice(3))) system[k.slice(3)] = v;
  system.id = str(sysFacts['import.v3.id']) ?? str(sysFacts['v3.id']) ?? tail(sysAddr).replace(/[^\w.-]+/g, '-');
  system.name = nameOf(sysFacts) ?? chosen.name;
  system.seed ??= `sse4-${system.id}`;
  system.epochT0 = epochMs;
  const age = num(sysFacts['system.age']);
  if (age !== undefined) system.age_Gyr = age / SECONDS_PER_GYR;
  system.rulePackId ??= '';
  system.rulePackVersion ??= '';
  system.tags ??= [];
  const about = str(sysFacts.description);
  if (about) system.notes ??= about;
  const gm = c.notes.get(sysAddr);
  if (gm) system.gmNotes = [str(system.gmNotes), ...gm].filter(Boolean).join('\n\n');
  system.nodes = nodes;
  if (Object.keys(models).length) system.models = models;
  account(sysFacts, '');

  // --- what to tell the person -------------------------------------------------------------------
  const list = (xs: string[]) => (xs.length > 6 ? `${xs.slice(0, 5).join(', ')} and ${xs.length - 5} more` : xs.join(', '));
  assumptions.push(`Read from Star System Explorer 4${kernelVersion ? ` (kernel ${kernelVersion})` : ''}, as the system stands at the campaign's date.`);
  if (measured.length) assumptions.push('The real planets and the Moon are placed from published mean orbits, good to a fraction of a degree for the planets and a few degrees for the Moon between 1800 and 2050.');
  if (drawn.length) assumptions.push(`The file does not say where these are on their orbits, so they start at their nearest point: ${list(drawn.map((a) => String(nameOf(facts[a]) ?? ids.get(a))))}.`);
  if (seas) assumptions.push('Star System Explorer 4 keeps how much water a world has, not how much of it is covered. The cover is estimated from the Earth: the same depth of water covers the same share.');
  if (pairs) assumptions.push('Paired stars circle a shared centre here, and what goes round both goes round that centre.');
  if (unnamed) assumptions.push('Objects nobody has named are called by their kind and a number, not by the catalogue names Star System Explorer 4 shows.');
  if (hidden) assumptions.push('What the game master kept from players is still marked hidden.');
  if (parked.length) assumptions.push(`On the way somewhere, so parked at the last world they were at: ${list(parked)}.`);
  if (partial.length) assumptions.push(`Drawn without some parts, which come from a pack this file does not hold: ${list(partial)}.`);

  const skipped: Sse4Read['skipped'] = [];
  const shapeWhy: Record<string, string> = {
    'no design': 'no design to draw it from, so it is an icon',
    stated: 'its design is figures with no parts, so it is an icon',
    form: 'a large structure with its own way of being drawn, so it is an icon',
    'not here': 'its design is in a pack this file does not hold, so it is an icon',
    broken: 'its design could not be drawn, so it is an icon'
  };
  for (const [why, names] of noShape) skipped.push({ name: `3D model of ${list(names)}`, reason: shapeWhy[why] });
  if (clouds.length) skipped.push({ name: list(clouds.map((a) => nameOf(facts[a]) ?? 'A far cloud of comets')), reason: 'so wide that the map would open with everything else as one dot' });
  if (massless.length) skipped.push({ name: `Mass of ${list(massless)}`, reason: 'Star System Explorer 4 adds it up from the parts; type it in by hand' });
  if (between.length) skipped.push({ name: list(between), reason: 'between the stars or gone, so in no system' });
  for (const [name, e] of [...left].sort(([x], [y]) => (x < y ? -1 : 1))) {
    skipped.push({ name: e.on.size > 1 && !LEFT.some((l) => l[1] === name) ? `${name} (on ${e.on.size} objects)` : name, reason: e.reason });
  }
  if ([...c.flights.keys()].some((a) => craft.includes(a))) skipped.push({ name: 'Flight plans and logs', reason: 'only where each ship is now is carried' });
  if (whole) {
    skipped.push({ name: 'Star systems nobody has opened, and the galaxy', reason: 'the file holds only what was opened; Star System Explorer 4 makes the rest as you look' });
    if (Math.abs(Number(c.nowS - PRESENT_S)) > SECONDS_PER_GYR / 1000) skipped.push({ name: 'Ageing to the campaign’s date', reason: 'worlds and stars are as they were made' });
    skipped.push(...c.beside);
  } else skipped.push({ name: 'History, weather and records', reason: 'they stay in SSE4: a single system file has no place for them' });

  return { system: system as unknown as System, assumptions, skipped };
}

/** The middle of a belt or ring, or a body's distance, metres. */
function middle(f: Row): number {
  const [a, b] = [num(f['body.radius_inner']), num(f['body.radius_outer'])];
  return num(f['orbit.semi_major_axis']) ?? (a !== undefined && b !== undefined ? (a + b) / 2 : Infinity);
}

/** Figures the GM pinned over the physics (`held.<fact>`), as V3's own pins. */
function pinsOf(f: Row): Record<string, number> | null {
  const out: Record<string, number> = {};
  const pin = (field: string, to: string, scale: number) => { const v = num(f[`held.${field}`]); if (v !== undefined) out[to] = v * scale; };
  pin('body.albedo', 'albedo', 1);
  pin('planet.surface_temperature', 'surfaceTempK', 1);
  pin('atmosphere.surface_pressure', 'pressureBar', 1e-5);
  pin('body.bulk_density', 'densityGcm3', 1e-3);
  pin('body.surface_field', 'magneticFieldGauss', 1e4);
  pin('star.flare_activity', 'flareActivity', 1);
  pin('body.thermal_inflation', 'gasThermalInflation', 1);
  pin('star.effective_temperature', 'effectiveTempK', 1);
  return Object.keys(out).length ? out : null;
}
