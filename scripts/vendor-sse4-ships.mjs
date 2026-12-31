// COPY SSE4'S SHIP SHAPES INTO THIS REPO: the code that turns a build recipe into a solid model, the
// parts it is made of, and the colours its surfaces are painted.
//
// SSE4's Shipyard keeps a ship as a recipe (`sse.build/1`: which part, clipped where), never as a
// mesh, so sending one to Star System Explorer 3 means building it here. The builder is SSE4's own
// (`packages/renderer/src/ship-build.ts` and `ship-mesh.ts`), bundled untouched: a second builder
// would be a second answer to what the ship looks like. PIN says which SSE4 commit it came from.
//
//   node scripts/vendor-sse4-ships.mjs ../star-system-explorer
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(process.argv[2] ?? '');
if (!process.argv[2] || !fs.existsSync(path.join(root, 'packages/renderer/src/ship-build.ts'))) {
  console.error('usage: node scripts/vendor-sse4-ships.mjs <path-to-sse4-checkout>');
  process.exit(2);
}
const git = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8' }).trim();
if (git('status', '--porcelain', '--', 'packages', 'packs')) {
  console.error('That SSE4 checkout has uncommitted changes. Vendor from a clean main commit.');
  process.exit(2);
}
const OUT = path.resolve('src/lib/sse4/ships');
fs.mkdirSync(OUT, { recursive: true });

const src = (p) => JSON.stringify(path.join(root, p));
await build({
  stdin: {
    contents: `export { buildShape } from ${src('packages/renderer/src/ship-build.ts')};
export { shipMesh, SURFACE_OF } from ${src('packages/renderer/src/ship-mesh.ts')};
export { stackPalette } from ${src('packages/ui-contract/src/parts.ts')};`,
    resolveDir: root,
    loader: 'ts'
  },
  bundle: true,
  format: 'esm',
  target: 'es2022',
  minify: true,
  legalComments: 'none',
  outfile: path.join(OUT, 'shape.js'),
  // SSE4's packages export everything through one index. Nothing here runs on import, so let the
  // bundler drop what the two builders never call (the whole session, otherwise).
  plugins: [{
    name: 'no-side-effects',
    setup(b) {
      b.onResolve({ filter: /^\.\.?\// }, async (args) => {
        if (args.pluginData === 'seen') return;
        const r = await b.resolve(args.path, { resolveDir: args.resolveDir, kind: args.kind, importer: args.importer, pluginData: 'seen' });
        return r.errors.length ? r : { path: r.path, sideEffects: false };
      });
    }
  }]
});

// The parts, less what only the Shipyard's own screens read (figures' sources, prose, credits).
const pack = (id) => JSON.parse(fs.readFileSync(path.join(root, `packs/${id}/pack.json`), 'utf8')).provides.other;
const { palette, designs } = pack('base-parts');
const KEEP = ['id', 'name', 'kind', 'points', 'shape', 'scale', 'motion', 'form', 'engine', 'figures', 'alone'];
const slim = (p) => {
  const q = Object.fromEntries(KEEP.filter((k) => p[k] !== undefined).map((k) => [k, p[k]]));
  if (q.figures) q.figures = Object.fromEntries(Object.entries(q.figures).map(([k, f]) => [k, { v: f.v, unit: f.unit }]));
  return q;
};
const skin = pack('base-ships').ship_styles.spine.skin.surfaces;
const parts = {
  palette: { ...Object.fromEntries(['port_sizes', 'mass_by_kind', 'structure', 'room_styles', 'wheels', 'legs', 'jets'].filter((k) => palette[k] !== undefined).map((k) => [k, palette[k]])), parts: palette.parts.map(slim) },
  designs: designs.filter((d) => d.made?.build).map((d) => ({ id: d.id, name: d.name, class: d.class, made: d.made })),
  skin: Object.fromEntries(Object.entries(skin).map(([k, s]) => [k, { albedo: s.albedo, roughness: s.roughness, metalness: s.metalness }]))
};
fs.writeFileSync(path.join(OUT, 'parts.json'), JSON.stringify(parts) + '\n');

const sha = (f) => createHash('sha256').update(fs.readFileSync(path.join(OUT, f))).digest('hex');
fs.writeFileSync(path.join(OUT, 'PIN'), `star-system-explorer ${git('rev-parse', 'HEAD')}\n${['shape.js', 'parts.json'].map((f) => `${sha(f)}  ${f}`).join('\n')}\n`);
for (const f of ['shape.js', 'parts.json']) console.log(f, fs.statSync(path.join(OUT, f)).size);
