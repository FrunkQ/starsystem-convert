// AN SSE4 SHIP AS A MODEL STAR SYSTEM EXPLORER 3 CAN SHOW. SSE4 keeps a ship as a recipe of parts;
// its own builder (vendored in `$lib/sse4/ships`) turns that into a solid, and this paints it.
import { buildShape, shipMesh, stackPalette, type Palette, type Piece, type Recipe } from '$lib/sse4/ships/shape.js';
import shipped from '$lib/sse4/ships/parts.json';
import { str, type Campaign } from './campaign';
import { hashOf, writeGlb, type Coat, type Mesh } from './glb';

type Rgb = [number, number, number];
const SKIN = shipped.skin as unknown as Record<string, { albedo: Rgb; roughness: number; metalness: number }>;
// The builder's own tones for glass, frames and openings (SSE4 ground-built.ts TONES), linear.
const TONES: Record<string, Rgb> = {
  dark: [0.025, 0.028, 0.03], trim: [0.16, 0.155, 0.145], glass: [0.07, 0.13, 0.12], light: [0.6, 0.6, 0.56], soil: [0.2, 0.175, 0.145]
};
/** Paint goes on hulls and tanks; a radiator stays black and a truss bare metal, as in SSE4. */
const PAINTED = new Set(['hull', 'tanks']);
/** Star System Explorer 3 thins any model above 30,000 triangles; keep under it by drawing rounds coarser. */
const MOST_TRIANGLES = 30_000;

export interface ShipModel {
  bytes: Uint8Array;
  hash: string;
  triangles: number;
  /** Along the nose, across, and up, metres. */
  size_m: [number, number, number];
  /** Parts the recipe names that neither the app nor the campaign's packs have. */
  missing: string[];
}

function linear(hexColour: string | undefined): Rgb | null {
  const m = /^#([0-9a-f]{6})$/i.exec(hexColour ?? '');
  if (!m) return null;
  return [0, 2, 4].map((i) => {
    const c = parseInt(m[1].slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
}

const isRecipe = (v: unknown): v is Recipe =>
  !!v && typeof v === 'object' && Array.isArray((v as Recipe).parts) && (v as Recipe).parts.length > 0;

/** The recipe behind a craft's `construct.design`, or why there is none to build. */
export function recipeOf(design: unknown, c: Pick<Campaign, 'designs' | 'packs'>): { recipe: Recipe } | { why: 'no design' | 'stated' | 'form' | 'not here' } {
  let d = design as Record<string, unknown> | null | undefined;
  if (!d || typeof d !== 'object') return { why: 'no design' };
  const ref = str(d.design);
  if (ref) {
    const inPacks = c.packs.flatMap((p) => {
      const all = (p as { provides?: { other?: { designs?: unknown } } })?.provides?.other?.designs;
      return Array.isArray(all) ? all : [];
    }).find((x) => x?.id === ref);
    d = (c.designs.get(ref)?.design ?? inPacks ?? shipped.designs.find((x) => x.id === ref)) as Record<string, unknown> | undefined;
    if (!d) return { why: 'not here' };
  }
  const made = (d.made && typeof d.made === 'object' ? d.made : d) as Record<string, unknown>;
  if (isRecipe(made.build)) return { recipe: made.build };
  if (isRecipe(made)) return { recipe: made };
  if (made.form || made.forms) return { why: 'form' };
  return { why: made.stated || made.of ? 'stated' : 'no design' };
}

export function modelOf(name: string, recipe: Recipe, packs: readonly unknown[]): ShipModel | null {
  const palette = stackPalette(shipped.palette as unknown as Palette, packs);
  const known = new Set(palette.parts.map((p) => p.id));
  const missing = [...new Set(recipe.parts.map((p) => p.part).filter((id) => !known.has(id)))];
  const shape = buildShape(recipe, palette);
  const paintOf = new Map(recipe.parts.map((p) => [p.key, linear(p.paint)]));

  // One pile of pieces per colour that is not the surface's own.
  const piles = new Map<string, { colour: Rgb | null; toned: boolean; pieces: Piece[] }>();
  for (const p of shape.pieces) {
    const colour = p.tone ? (linear(p.hue) ?? TONES[p.tone] ?? null) : (p.part && paintOf.get(p.part)) || null;
    const key = `${p.tone ? 'tone' : 'paint'} ${colour?.join() ?? ''}`;
    const pile = piles.get(key) ?? { colour, toned: !!p.tone, pieces: [] };
    pile.pieces.push(p);
    piles.set(key, pile);
  }

  for (const segments of [24, 16, 12, 8]) {
    const meshes: Mesh[] = [];
    let triangles = 0;
    for (const pile of piles.values()) {
      const m = shipMesh({ pieces: pile.pieces }, { segments, panel_m: 2 });
      triangles += m.triangles;
      for (const [surface, b] of Object.entries(m.surfaces)) {
        if (!b?.indices.length) continue;
        const own = SKIN[surface] ?? SKIN.hull;
        const colour = pile.colour && (pile.toned || PAINTED.has(surface)) ? pile.colour : own.albedo;
        const coat: Coat = { name: surface, colour, roughness: own.roughness, metalness: pile.colour && colour === pile.colour ? 0 : own.metalness };
        // SSE4 builds along x, nose forward, z up. glTF and SSE3 want the nose along +z and y up.
        // Turning the axes round in step is a plain rotation, so faces keep their winding.
        meshes.push({ coat, positions: turned(b.positions), normals: turned(b.normals), indices: Uint32Array.from(b.indices) });
      }
    }
    if (!triangles) return null;
    if (triangles > MOST_TRIANGLES && segments > 8) continue;
    const bytes = writeGlb(name, meshes);
    return { bytes, hash: hashOf(bytes), triangles, size_m: sizeOf(meshes), missing };
  }
  return null;
}

function sizeOf(meshes: readonly Mesh[]): [number, number, number] {
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  for (const { positions: p } of meshes) {
    for (let i = 0; i < p.length; i++) { low[i % 3] = Math.min(low[i % 3], p[i]); high[i % 3] = Math.max(high[i % 3], p[i]); }
  }
  const [x, y, z] = high.map((h, i) => h - low[i]);
  return [z, x, y];
}

function turned(v: Float32Array): Float32Array {
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i += 3) { out[i] = v[i + 1]; out[i + 1] = v[i + 2]; out[i + 2] = v[i]; }
  return out;
}
