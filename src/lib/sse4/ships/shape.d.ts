// What this tool uses of SSE4's ship builder (shape.js, vendored by scripts/vendor-sse4-ships.mjs).
export interface Piece { system: string; part?: string; tone?: 'dark' | 'trim' | 'glass' | 'light' | 'soil'; hue?: string }
export interface Recipe { format: string; name?: string; parts: { key: string; part: string; paint?: string }[]; crew?: number }
export interface Palette { parts: { id: string }[] }
export interface Buffers { positions: Float32Array; normals: Float32Array; indices: Uint32Array }
export function buildShape(recipe: Recipe, palette: Palette): {
  pieces: Piece[];
  placed: { key: string; part: { kind: string; name: string } }[];
  notes: string[];
  length_m: number;
  across_m: number;
};
export function shipMesh(shape: { pieces: Piece[] }, o: { segments: number; panel_m: number }): {
  surfaces: Record<string, Buffers | undefined>;
  triangles: number;
};
export function stackPalette(base: Palette, packs: readonly unknown[]): Palette;
