// OPENING THE FILE STAR SYSTEM EXPLORER 4 SAVES: a campaign (`sse.campaign-save/1` and `/2`), as
// JSON or as the `.json.gz` it downloads.
//
// A campaign holds no system as such. It holds a chronicle: every event since the universe was made,
// each one setting or clearing facts on things named by an address (`u:x/sys:sol/body:earth`). What a
// world is now is those events laid over each other in order, up to the campaign's own date. That is
// bookkeeping, not physics: a system SSE4 grew was written down in full by the event that kept it, so
// no kernel is needed to read one back (checked against the kernel, 31 Dec 2026: every fact stored is
// the fact it resolves).
//
// What is NOT in the file is anything SSE4 works out again from the universe's seed: star systems
// nobody opened, a world aged to a later date, weather, terrain.
import { gunzipSync } from 'fflate';
import { decodeCbor, type Cbor } from './cbor';
import { hex } from './sha256';

export type Row = Record<string, unknown>;
export type Facts = Record<string, Row>;

/** The highest campaign file number this reads. */
const READS_UP_TO = 2;
/** A universe's present, in its own seconds, where the file does not say otherwise: J2000 for the real sky. */
export const PRESENT_S = 435494880000000000n;

interface Event {
  id: string;
  kind: string;
  subject: string[];
  activated: { s: bigint; ns: number };
  stamp: bigint;
  set: Record<string, Row>;
  unset: Record<string, string[]>;
  data: Row | null;
}

export interface Campaign {
  title: string;
  seed: string | null;
  /** The campaign's date, universe seconds. */
  nowS: bigint;
  facts: Facts;
  /** Designs kept in the campaign, newest of each. */
  designs: Map<string, { name?: string; design: Record<string, unknown> }>;
  /** Each craft's flight log, in the order written, withdrawals taken out: the pieces' own JSON. */
  flights: Map<string, FlightPiece[]>;
  /** GM notes by what they are about. */
  notes: Map<string, string[]>;
  /** Packs the campaign brought with it (parts and designs may be in them). */
  packs: unknown[];
  /** Systems with something in them, in address order. */
  systems: { address: string; name: string }[];
  /** Things the campaign holds beside its systems, in words. */
  beside: { name: string; reason: string }[];
}

export interface FlightPiece { from_s: number; to_s?: number; state: { kind: string } & Record<string, unknown> }

export const isGzip = (b: Uint8Array) => b.length > 2 && b[0] === 0x1f && b[1] === 0x8b;

/** The file's text, unzipped if it was zipped. */
export function textOf(bytes: Uint8Array): string {
  return new TextDecoder('utf-8').decode(isGzip(bytes) ? gunzipSync(bytes) : bytes).replace(/^\uFEFF/, '');
}

export const looksLikeCampaign = (head: string) => /"schema"\s*:\s*"sse\.campaign-save\//.test(head);

const obj = (v: unknown): Row | null =>
  v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Uint8Array) ? (v as Row) : null;
export const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
export const num = (v: unknown): number | undefined => {
  const x = typeof v === 'bigint' ? Number(v) : v;
  return typeof x === 'number' && Number.isFinite(x) ? x : undefined;
};
const whole = (v: unknown): bigint =>
  typeof v === 'bigint' ? v : typeof v === 'number' && Number.isFinite(v) ? BigInt(Math.floor(v)) : 0n;

const ID_BYTES = 32;

function fromHex(h: unknown): Uint8Array {
  if (typeof h !== 'string' || h.length % 2 || /[^0-9a-f]/i.test(h)) throw new Error('an event in this file is damaged');
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(2 * i, 2 * i + 2), 16);
  return out;
}

/** A list of events in any form a file carries: the kernel's hex rows, or packed frames as base64. */
function frames(list: unknown): { id: string; body: Uint8Array }[] {
  if (Array.isArray(list)) return list.map((e) => ({ id: String(obj(e)?.id ?? ''), body: fromHex(obj(e)?.cbor) }));
  const p = obj(list);
  if (!p) return [];
  if (p.format === 'sse.events.kept/1') {
    throw new Error('this is the copy a browser keeps for itself, without its events. In Star System Explorer 4, use Download to get the whole campaign');
  }
  if (p.format !== 'sse.events.packed/1' || typeof p.base64 !== 'string') {
    throw new Error('its events are packed in a way this tool does not know');
  }
  const raw = atob(p.base64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  const view = new DataView(bytes.buffer);
  const out: { id: string; body: Uint8Array }[] = [];
  for (let at = 0; at < bytes.length;) {
    if (at + ID_BYTES + 4 > bytes.length) throw new Error('its events end part way through');
    const n = view.getUint32(at + ID_BYTES);
    const from = at + ID_BYTES + 4;
    if (from + n > bytes.length) throw new Error('its events end part way through');
    out.push({ id: hex(bytes.subarray(at, at + ID_BYTES)), body: bytes.subarray(from, from + n) });
    at = from + n;
  }
  return out;
}

function eventsOf(list: unknown): Event[] {
  const out = frames(list).map(({ id, body }) => {
    const e = obj(decodeCbor(body) as Cbor);
    if (!e) throw new Error('an event in this file is damaged');
    const p = obj(e.payload) ?? {};
    const at = obj(e.activated_at) ?? {};
    return {
      id,
      kind: str(e.kind) ?? '',
      subject: Array.isArray(e.subject) ? e.subject.map(String) : [],
      activated: { s: whole(at.s), ns: num(at.ns) ?? 0 },
      stamp: whole(e.recognised_at),
      set: (obj(p.set) ?? {}) as Record<string, Row>,
      unset: (obj(p.unset) ?? {}) as Record<string, string[]>,
      data: obj(p.data)
    };
  });
  const cmp = (a: bigint | number | string, b: bigint | number | string) => (a < b ? -1 : a > b ? 1 : 0);
  return out.sort((a, b) =>
    cmp(a.activated.s, b.activated.s) || cmp(a.activated.ns, b.activated.ns) || cmp(a.stamp, b.stamp) || cmp(a.id, b.id));
}

export const parentAddress = (a: string): string | null => {
  const i = a.lastIndexOf('/');
  return i < 0 ? null : a.slice(0, i);
};
/** `u:x/sys:40/star:1` -> `star:1`. */
export const tail = (a: string) => a.slice(a.lastIndexOf('/') + 1);

/** What a thing belongs to: what it says it orbits, else the address above it (SSE4's one host rule). */
export function hostOf(a: string, row: Row | undefined): string | null {
  const named = str(row?.['orbit.host']) ?? str(row?.parent);
  return named && named !== a ? named : parentAddress(a);
}

function dropWithdrawn(facts: Facts) {
  const gone = Object.keys(facts).filter((a) => {
    let at: string | null = a;
    for (let i = 0; at && i <= 64; i++) {
      const row: Row | undefined = facts[at];
      if (row?.withdrawn === true || row?.['construct.retired'] === true) return true;
      at = hostOf(at, row);
    }
    return false;
  });
  for (const a of gone) delete facts[a];
}

/** A thing's name as SSE4 says it: the one typed over it, else its own. */
export const nameOf = (row: Row | undefined): string | undefined =>
  str(row?.['name.common']) ?? str(row?.name) ?? str(row?.['v3.name']) ?? str(row?.['v3.node.name']);

const IN_A_SYSTEM = /^(star|body|belt):/;

function systemsIn(facts: Facts): Campaign['systems'] {
  const found = new Set<string>();
  for (const a of Object.keys(facts)) {
    const parts = a.split('/');
    const i = parts.findIndex((p) => p.startsWith('sys:'));
    if (i >= 0 && i + 1 < parts.length && IN_A_SYSTEM.test(parts[i + 1])) found.add(parts.slice(0, i + 1).join('/'));
  }
  return [...found].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    .map((address, i) => ({ address, name: nameOf(facts[address]) ?? `System ${i + 1}` }));
}

const cache = new WeakMap<Uint8Array, Campaign>();

/** Read a campaign file. Throws with a reason a person can act on. */
export function readCampaign(bytes: Uint8Array): Campaign {
  const had = cache.get(bytes);
  if (had) return had;
  const doc = obj(JSON.parse(textOf(bytes)));
  const version = /^sse\.campaign-save\/(\d+)$/.exec(str(doc?.schema) ?? '');
  if (!doc || !version) throw new Error('it is not a Star System Explorer 4 campaign');
  if (Number(version[1]) > READS_UP_TO) {
    throw new Error('it was saved by a newer Star System Explorer 4 than this tool knows. The converter needs an update first');
  }
  const ex = obj(doc.export);
  if (!ex) throw new Error('the campaign has no history in it');

  const events = eventsOf(ex.events);
  const root = str(doc.root) ?? str(ex.root) ?? '';
  let nowS = PRESENT_S;
  for (const e of events) {
    if (e.kind === 'time.campaign_now') {
      const v = e.set[root]?.['campaign.now'];
      if (v !== undefined) nowS = whole(v);
    }
  }

  const facts: Facts = Object.create(null);
  const designs: Campaign['designs'] = new Map();
  for (const e of events) {
    if (e.activated.s > nowS) continue;
    for (const [a, fields] of Object.entries(e.unset)) for (const f of fields) if (facts[a]) delete facts[a][f];
    for (const [a, fields] of Object.entries(e.set)) facts[a] = Object.assign(facts[a] ?? Object.create(null), fields);
    if (e.kind === 'ship.design' && e.data) {
      const id = str(e.data.id);
      if (!id) continue;
      if (e.data.withdraw === true) { designs.delete(id); continue; }
      try {
        const design = obj(JSON.parse(String(e.data.design)));
        if (design) designs.set(id, { name: str(e.data.name) ?? str(design.name), design });
      } catch { /* a design this tool cannot read: the ship says so when it gets there */ }
    }
  }
  dropWithdrawn(facts);

  // The GM's side of the file, kept apart in the export: flight logs and notes.
  const record = [...eventsOf(ex.record), ...events.filter((e) => e.kind.startsWith('record.'))];
  const undone = new Set(record.flatMap((e) => (e.kind === 'record.flight' && e.data?.entry === 'withdraw' ? [String(e.data.withdraws)] : [])));
  const flights: Campaign['flights'] = new Map();
  for (const e of record) {
    if (e.kind !== 'record.flight' || e.data?.entry !== 'piece' || undone.has(e.id) || !e.subject[0]) continue;
    try {
      const p = JSON.parse(String(e.data.body)) as FlightPiece;
      if (p?.state?.kind) flights.set(e.subject[0], [...(flights.get(e.subject[0]) ?? []), p]);
    } catch { /* an entry this tool cannot read */ }
  }
  const replaced = new Set(record.flatMap((e) => (e.kind === 'record.note' && str(e.data?.supersedes) ? [String(e.data!.supersedes)] : [])));
  const notes: Campaign['notes'] = new Map();
  for (const e of record) {
    const t = str(e.data?.text)?.trim();
    if (e.kind !== 'record.note' || !t || replaced.has(e.id) || e.activated.s > nowS || !e.subject[0]) continue;
    notes.set(e.subject[0], [...(notes.get(e.subject[0]) ?? []), t]);
  }

  const stack = obj(doc.stack);
  const packs = Array.isArray(stack?.added) ? stack.added : [];
  const work = obj(doc.workspace) ?? {};
  const count = (v: unknown) => (Array.isArray(v) ? v.length : 0);
  const beside: Campaign['beside'] = [];
  const add = (n: number, one: string, many: string, reason: string) => {
    if (n) beside.push({ name: `${n} ${n === 1 ? one : many}`, reason });
  };
  add(count(work.bookmarks), 'postcard', 'postcards', 'Star System Explorer 4 only');
  add(count(obj(doc.assets)?.items), 'picture or uploaded file', 'pictures and uploaded files', 'not carried by this tool');
  add(packs.length + (stack?.campaign || count(stack?.changes) ? 1 : 0), 'pack or physics change', 'packs and physics changes', 'other programs have their own physics');
  if (obj(doc.seats)) beside.push({ name: 'Player seats and screens', reason: 'Star System Explorer 4 only' });

  const c: Campaign = {
    title: str(doc.title) ?? 'Campaign',
    seed: str(ex.seed) ?? null,
    nowS, facts, designs, flights, notes, packs,
    systems: systemsIn(facts),
    beside
  };
  cache.set(bytes, c);
  return c;
}
