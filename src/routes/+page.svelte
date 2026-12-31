<script lang="ts">
  // The page uses the same module other sites load (src/lib/module), so what works here works there.
  import {
    open, write, countBodies, formats, checkSse4, ConvertError,
    type Sse4Check, type FormatId, type OpenedFile, type BodyPreview, type SseSystem, type Report
  } from '$lib/module';
  import { download, hasModels } from '$lib/convert/output';
  import { resolveStar, systemsAround, nameOf, distanceLyOf, type SimbadRow } from '$lib/convert/realsky';
  import { LINKS, HOW_TO } from '$lib/links';
  import PixelText from '$lib/components/PixelText.svelte';

  type Phase = 'idle' | 'loaded' | 'working' | 'done' | 'error';

  let phase = $state<Phase>('idle');
  let dragging = $state(false);
  let problem = $state('');

  let fileName = $state('');
  let bytes = $state<Uint8Array | null>(null);
  let format = $state<FormatId | null>(null);
  let adapter = $state<OpenedFile | null>(null);
  let subtitle = $state('');
  let systems = $state<{ name: string }[]>([]);
  let chosen = $state(0);
  let bodies = $state<BodyPreview[]>([]);

  // The mass slider is logarithmic because the range it covers is: a ring particle and a gas giant
  // are twelve orders of magnitude apart, and a linear control spends all its travel in the last
  // inch. Bodies at or above the threshold are converted.
  //
  // RIGHT MEANS MORE (owner, 2026-09-23). The slider used to BE the mass threshold, so dragging right
  // raised the cut-off and took bodies away - backwards from every other "how much" control. It is
  // now a mirror of the threshold: far left brings the heaviest body alone, far right brings
  // everything. Its ends are the file's own lightest and heaviest bodies, as in the engine's import
  // dialogue, so none of its travel is spent on masses the file does not contain.
  let logMin = $state(15);
  let logMax = $state(30);
  let sliderPos = $state(20);
  const logThreshold = $derived(logMin + logMax - sliderPos);
  const threshold = $derived(Math.pow(10, logThreshold));
  // log10 -> pow10 does not round-trip exactly, and the error lands exactly on the body whose own
  // mass set an endpoint. A hair of tolerance keeps the boundary body counted, and the SAME number
  // is handed to the converter so the count and the result cannot disagree.
  const effectiveThreshold = $derived(threshold * (1 - 1e-9));
  const included = $derived(bodies.filter((b) => b.massKg >= effectiveThreshold).length);

  interface Shown { system: SseSystem; counts: Report['counts']; assumptions: string[]; skipped: Report['skipped'] }
  const fromReport = (system: SseSystem, r: Report): Shown =>
    ({ system, counts: r.counts, assumptions: r.assumptions, skipped: r.skipped });
  // Every writable format, in the order the page has always offered them.
  const OUTPUTS = ['sse', 'spaceengine', 'ubox']
    .map((id) => formats().find((f) => f.id === id && f.writable))
    .filter((f) => !!f)
    .map((f) => ({ id: f.id, label: f.label, extension: f.output!.extension, note: f.output!.note }));

  let result = $state<Shown | null>(null);

  const EARTH = 5.972e24;
  const fmtMass = (kg: number) =>
    kg >= EARTH / 100 ? `${(kg / EARTH).toPrecision(2)} Earth masses` : `${kg.toExponential(1)} kg`;
  const fmtSize = (n: number) =>
    n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`;

  // --- a real star, looked up in the catalogues ---
  let skyQuery = $state('');
  let skyBusy = $state(false);
  let skyNote = $state('');
  let skyError = $state('');
  let skyCandidates = $state<SimbadRow[]>([]);
  /** Set when the result came from the catalogues rather than a file, so the page can say what that means. */
  let fromSky = $state(false);

  function reset() {
    phase = 'idle'; problem = ''; bytes = null; format = null; adapter = null;
    subtitle = ''; systems = []; chosen = 0; bodies = []; result = null;
    skyNote = ''; skyError = ''; skyCandidates = []; fromSky = false; lastNotes = []; v4 = null; v4Busy = false; v4Error = '';
  }

  async function lookUp() {
    const q = skyQuery.trim();
    if (!q || skyBusy) return;
    skyBusy = true; skyError = ''; skyNote = ''; skyCandidates = [];
    try {
      const r = await resolveStar(q);
      skyNote = r.note;
      if (r.kind === 'choose') { skyCandidates = r.candidates; return; }
      await buildFrom(r.hit);
    } catch (e) {
      skyError = (e as Error).message;
    } finally {
      skyBusy = false;
    }
  }

  async function pickStar(hit: SimbadRow) {
    skyBusy = true; skyError = ''; skyCandidates = [];
    try { await buildFrom(hit); } catch (e) { skyError = (e as Error).message; } finally { skyBusy = false; }
  }

  async function buildFrom(hit: SimbadRow) {
    const out = await systemsAround(hit);
    const star = nameOf(hit);
    if (out.targetDropped) {
      throw new Error(`${star} was found, but the catalogues do not say enough about it to build a system: ${out.targetDropped}.`);
    }
    const found = out.systems[out.chosen];
    if (!found) throw new Error(`${star} was found, but nothing around it could be built into a system.`);

    // One system in, one system out, so nothing else is fetched and nothing needs explaining. The
    // only thing worth saying is when the match was by distance rather than by name.
    const assumptions = [
      ...out.warnings,
      ...(out.matched ? [] : [`No system in the catalogues is named after ${star}, so the one nearest to it, ${found.name}, is shown.`])
    ];
    result = { system: found.system as unknown as SseSystem, counts: countBodies(found.system as unknown as SseSystem), assumptions, skipped: [] };
    fileName = found.name;
    fromSky = true;
    phase = 'done';
  }

  async function take(f: File | null | undefined) {
    if (!f) return;
    reset();
    fileName = f.name;
    const raw = new Uint8Array(await f.arrayBuffer());
    try {
      adapter = open(f.name, raw);
    } catch (e) {
      problem = e instanceof ConvertError && e.code === 'unknown_format'
        ? `${f.name} is not a format this tool reads. Drop a .ubox, .sc, .pak, .json, .sse.zip or .json.gz.`
        : (e as Error).message;
      phase = 'error';
      return;
    }
    bytes = raw; format = adapter.format;
    subtitle = adapter.subtitle;
    systems = adapter.systems;
    loadBodies();
    phase = 'loaded';
  }

  function loadBodies() {
    if (!adapter || !bytes) return;
    try { bodies = adapter.bodies(chosen); } catch { bodies = []; }
    // Fit the slider to THIS system's bodies, and start it at the recommended cut-off, clamped into
    // that range - a file whose lightest body is heavier than the recommendation starts at "all".
    const logs = bodies.filter((b) => b.massKg > 0).map((b) => Math.log10(b.massKg));
    if (!logs.length) return;
    logMin = Math.min(...logs);
    logMax = Math.max(...logs);
    const start = Math.min(logMax, Math.max(logMin, Math.log10(adapter.massFilter?.recommendedMinKg || 1)));
    sliderPos = logMin + logMax - start;
  }

  function pick(i: number) { chosen = i; loadBodies(); }

  async function convert() {
    if (!adapter || !bytes) return;
    phase = 'working';
    // Yield once so the browser paints the working state before a multi-megabyte file blocks the
    // thread. Without it the page appears frozen for the whole conversion.
    await new Promise((r) => setTimeout(r, 20));
    try {
      const r = adapter.read({ system: chosen, minBodyMassKg: effectiveThreshold });
      result = fromReport(r.system, r.report);
      phase = 'done';
    } catch (e) {
      problem = (e as Error).message;
      phase = 'error';
    }
  }

  // Universe Sandbox has no ring object, so a ring there is a cloud of bodies. Off by default: a few
  // hundred extra objects is a real cost and most people converting a system want the system.
  let ringParticles = $state(false);
  let lastNotes = $state<string[]>([]);

  // WHAT STAR SYSTEM EXPLORER 4 WILL MAKE OF IT, from SSE4's own importer (vendored as wasm, loaded
  // on the first click). SSE4 opens the same .json; this is the account of what happens on arrival.
  let v4 = $state<Sse4Check | null>(null);
  let v4Busy = $state(false);
  let v4Error = $state('');
  async function askV4() {
    if (!result || v4Busy) return;
    v4Busy = true; v4Error = '';
    try { v4 = await checkSse4(result.system); } catch (e) { v4Error = (e as Error).message; } finally { v4Busy = false; }
  }
  const pct = (x: number) => `${(x * 100).toPrecision(2)}%`;

  function save(id: FormatId) {
    if (!result) return;
    const { file, losses } = write(result.system, id, { particlesPerRing: ringParticles ? 120 : 0 });
    lastNotes = losses;
    download((file.text ?? file.bytes)!, file.fileName, file.mime);
  }

  const hasRings = $derived(
    !!result?.system.nodes?.some((n) => ['ring', 'belt'].includes((n as { roleHint?: string }).roleHint ?? ''))
  );

  function onDrop(e: DragEvent) {
    e.preventDefault(); dragging = false;
    take(e.dataTransfer?.files?.[0]);
  }

  // Ships with models go to Star System Explorer in its own zip, the models as real files beside the system.
  const withModels = $derived(!!result && hasModels(result.system as never));

  const total = $derived(
    result ? result.counts.stars + result.counts.planets + result.counts.moons + result.counts.rings + result.counts.other : 0
  );
</script>

<svelte:head><title>Star System Converter</title></svelte:head>

<!-- The name in the hub's 5x7 pixel face - the one retro touch the family shares. The SVG carries its
     own label, so the heading reads as text to a screen reader and to search. -->
<h1 class="pixel-title" aria-label="Star System Converter"><PixelText text="Star System Converter" scale={4} /></h1>
<p class="lede">
  Move a star system between <strong>Universe Sandbox</strong>, <strong>SpaceEngine</strong> and
  <strong>Star System Explorer</strong>, or pull a real one out of the star catalogues. Files you drop
  here never leave this tab &mdash; the only thing this site ever sends anywhere is a star&rsquo;s name,
  when you look one up.
</p>
<!-- THE PROMISE WAS REWORDED, NOT WEAKENED. It used to say "there is no server here to upload it to",
     which stopped being literally true when the planet lookup needed one route to reach the NASA
     archive (it sends no CORS headers). What a person cares about - that their save goes nowhere - is
     exactly as true as before: that route accepts one kind of catalogue query and nothing else. A
     privacy sentence that is almost true is the kind somebody eventually checks. -->

<div class="notice">
  <h2>Beta, and honestly a bit thrown together</h2>
  <p>
    This is built out of the import code that already runs inside Star System Explorer, wired up to a
    web page over a couple of sittings. It works, but it has not met many files yet, and yours may
    well be the one that breaks it.
  </p>
  <!-- Owner, 2026-09-24: set the expectation so testers report what matters, not every small drift.
       Water is the example because it is the real one: it is what the first round of reports was. -->
  <p>
    <strong>Expect to finish it by hand.</strong> These programs model a world differently &mdash;
    Universe Sandbox has one &ldquo;water&rdquo;, where Star System Explorer keeps ocean, ice and cloud
    apart &mdash; so every conversion makes some broad assumptions. It aims to get you most of the way
    there; small differences are the nature of the job.
  </p>
  <p>
    What does help us: if a file will not load, or a system comes out badly wrong, please say so in
    <a href={LINKS.discordChannel} target="_blank" rel="noopener noreferrer">{LINKS.discordChannelName}</a>
    on <a href={LINKS.discordInvite} target="_blank" rel="noopener noreferrer">our Discord</a> (that
    second link is the one to use if you are not in the server yet), or open an issue on
    <a href={LINKS.repo} target="_blank" rel="noopener noreferrer">GitHub</a>. A copy of the file that
    went wrong helps enormously.
  </p>
</div>

{#if phase === 'idle' || phase === 'error'}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <section
    class="drop" class:dragging
    ondragover={(e) => { e.preventDefault(); dragging = true; }}
    ondragleave={() => (dragging = false)}
    ondrop={onDrop}
  >
    <p class="drop-title">Drop a save file here</p>
    <label class="browse">
      <input type="file" accept=".ubox,.sc,.pak,.json,.zip,.gz" onchange={(e) => take(e.currentTarget.files?.[0])} />
      <span class="cta">Choose a file</span>
    </label>
    <p class="hint">.ubox &middot; .sc &middot; .pak &middot; .json &middot; .sse.zip &middot; .json.gz</p>
    <!-- Said where the file goes in, not only inside the folded explanation below: somebody dropping
         a save with a hand-painted planet in it should know before they start that the painting is
         not coming. -->
    <p class="dataonly">
      Converts the system&rsquo;s <strong>data</strong> only &mdash; stars, planets, orbits, masses,
      composition. Textures, 3D models and render settings stay behind, except that ships from
      Star System Explorer 4 go to Star System Explorer 3 as models.
    </p>
  </section>

  <!-- A REAL STAR, AS THE SECOND WAY IN. No file needed: the catalogues are the source. It sits
       beside the drop zone rather than behind a tab because it is the same job - get a system into
       one of three formats - and somebody who has no save yet is exactly who it is for. -->
  <section class="panel sky">
    <h2>Or look up a real star</h2>
    <p class="sub">
      Any catalogued star &mdash; its companions and every confirmed planet, straight from SIMBAD and the
      NASA Exoplanet Archive. One system at a time, which is what the other two programs load.
    </p>
    <!-- The pointer for anyone who came wanting more than one - said BEFORE they search, where the
         decision is made, rather than as an apology afterwards. -->
    <p class="sub more">
      After a whole neighbourhood of stars instead?
      <a href={LINKS.engine} target="_blank" rel="noopener noreferrer">Star System Explorer</a> imports
      straight from the sky itself &mdash; every star within a distance you choose, as a map &mdash; and can
      fill in the planets and moons the catalogues have never found.
    </p>
    <form class="skyform" onsubmit={(e) => { e.preventDefault(); lookUp(); }}>
      <input
        type="text" bind:value={skyQuery} placeholder="TRAPPIST-1, Sirius, eps Eri, Kepler-90…"
        aria-label="Star name" autocomplete="off" spellcheck="false" disabled={skyBusy}
      />
      <button class="cta" type="submit" disabled={skyBusy || !skyQuery.trim()}>
        {skyBusy ? 'Looking…' : 'Look up'}
      </button>
    </form>
    {#if skyNote}<p class="skynote">{skyNote}</p>{/if}
    {#if skyError}<p class="problem">{skyError}</p>{/if}
    {#if skyCandidates.length}
      <div class="choices sky-choices">
        {#each skyCandidates as c (c.main_id)}
          <button class="choice" disabled={skyBusy || !(Number(c.plx_value) > 0)} onclick={() => pickStar(c)}>
            {nameOf(c)}
            <span class="why">{Number(c.plx_value) > 0 ? `${distanceLyOf(c).toFixed(1)} ly` : 'no distance'}</span>
          </button>
        {/each}
      </div>
    {/if}
  </section>

  <!-- WHERE PEOPLE ACTUALLY GET STUCK is a step earlier than this page: finding the file at all.
       Folded, beside the drop zone, so it is there for anyone hunting and invisible to anyone who
       already has their save in hand. -->
  <div class="howtos">
    {#each HOW_TO as h (h.format)}
      <details class="howto">
        <summary>{h.title}</summary>
        <ol>{#each h.steps as s, i (i)}<li>{s}</li>{/each}</ol>
        {#if h.video}
          <p><a href={h.video} target="_blank" rel="noopener noreferrer">Watch someone do it</a></p>
        {/if}
      </details>
    {/each}
  </div>
{/if}

{#if problem}
  <p class="problem">{problem}</p>
{/if}

{#if phase === 'loaded' || phase === 'working'}
  <section class="panel step">
    <h2>{fileName}</h2>
    <p class="sub">
      {adapter?.label}{subtitle ? ` · ${subtitle}` : ''} · {fmtSize(bytes?.length ?? 0)}
    </p>

    {#if systems.length > 1}
      <div class="field">
        <span class="label">Which system?</span>
        <div class="choices">
          {#each systems as s, i (i)}
            <button class="choice" class:on={i === chosen} onclick={() => pick(i)}>{s.name}</button>
          {/each}
        </div>
      </div>
    {/if}

    {#if adapter?.massFilter && bodies.length}
      <div class="field">
        <span class="label">How much to bring across</span>
        <input type="range" min={logMin} max={logMax} step="any" bind:value={sliderPos} aria-label="How much to bring across" />
        <div class="ends" aria-hidden="true"><span>Just the biggest</span><span>Everything</span></div>
        <p class="hint left">
          <strong>{included}</strong> of {bodies.length} bodies — everything down to {fmtMass(threshold)}.
          {#if included > 150}<br /><em>That is a lot of bodies; the conversion may take a moment.</em>{/if}
        </p>
      </div>
    {/if}

    <div class="actions">
      <button class="cta" onclick={convert} disabled={phase === 'working'}>
        {phase === 'working' ? 'Converting…' : 'Convert'}
      </button>
      <button class="plainbtn" onclick={reset}>Start again</button>
    </div>
  </section>
{/if}

{#if phase === 'done' && result}
  <section class="panel step">
    <h2>{result.system.name || 'Converted system'}</h2>
    <p class="sub">
      {total} objects — {result.counts.stars} star{result.counts.stars === 1 ? '' : 's'},
      {result.counts.planets} planet{result.counts.planets === 1 ? '' : 's'},
      {result.counts.moons} moon{result.counts.moons === 1 ? '' : 's'}{#if result.counts.rings}, {result.counts.rings} ring{result.counts.rings === 1 ? '' : 's'}{/if}{#if result.counts.other}, {result.counts.other} other{/if}
    </p>

    {#if fromSky}
      <!-- What a catalogue system IS, said once and plainly: the measured part of it. The engine
           exists to fill in the rest, and this is the moment somebody is most likely to want it. -->
      <div class="skyfrom">
        <p>
          This is what has been <strong>measured</strong> &mdash; the stars and the confirmed planets, nothing
          invented. Catalogues rarely know about moons, belts or smaller worlds.
        </p>
        <p>
          <a href={LINKS.engine} target="_blank" rel="noopener noreferrer">Star System Explorer</a> can
          fill those in around the real ones, if you want the whole system rather than the survey.
        </p>
      </div>
    {/if}

    <p class="label">Save it as</p>
    <div class="outputs">
      {#each OUTPUTS as o (o.id)}
        <button class="cta" onclick={() => save(o.id)} title={o.note}>{o.label} {o.id === 'sse' && withModels ? '.sse.zip' : o.extension}</button>
      {/each}
    </div>

    {#if hasRings}
      <label class="opt">
        <input type="checkbox" bind:checked={ringParticles} />
        <span>
          Scatter rings and belts into particles for Universe Sandbox
          <em>— it has no ring object, so this adds a few hundred small bodies.</em>
        </span>
      </label>
    {/if}

    {#if lastNotes.length}
      <div class="notes">
        <p class="label">That format could not take everything</p>
        <ul>{#each lastNotes as n, i (i)}<li>{n}</li>{/each}</ul>
      </div>
    {/if}

    {#if result.assumptions.length}
      <details class="sub-fold">
        <summary>{result.assumptions.length} assumption{result.assumptions.length === 1 ? '' : 's'} made</summary>
        <ul>{#each result.assumptions as a, i (i)}<li>{a}</li>{/each}</ul>
      </details>
    {/if}

    {#if result.skipped.length}
      <details class="sub-fold">
        <summary>{result.skipped.length} thing{result.skipped.length === 1 ? '' : 's'} left behind</summary>
        <ul>{#each result.skipped as s, i (i)}<li>{s.name} <span class="why">({s.reason.replace(/-/g, ' ')})</span></li>{/each}</ul>
      </details>
    {/if}

    {#if format !== 'sse4'}
    <div class="v4">
      <p class="label">In Star System Explorer 4</p>
      {#if !v4}
        <p class="sub">SSE4 opens the Star System Explorer .json too. It keeps what the file states as authored and works the rest out again.</p>
        <button class="choice" onclick={askV4} disabled={v4Busy}>{v4Busy ? 'Asking SSE4’s importer…' : 'Show what SSE4 will make of it'}</button>
        {#if v4Error}<p class="problem">SSE4’s importer could not read it: {v4Error}</p>{/if}
      {:else}
        {@const off = v4.differences.filter((d) => !d.within)}
        <p class="sub">
          {v4.counts.bodies} bod{v4.counts.bodies === 1 ? 'y' : 'ies'}{#if v4.counts.constructs}, {v4.counts.constructs} construct{v4.counts.constructs === 1 ? '' : 's'}{/if},
          {v4.counts.facts} authored facts.
          {#if v4.differences.length}
            SSE4 works out {v4.differences.length} value{v4.differences.length === 1 ? '' : 's'} again;
            {off.length ? `${off.length} ${off.length === 1 ? 'comes' : 'come'} out noticeably different from the file's.` : 'all agree with the file.'}
          {/if}
        </p>
        {#if off.length}
          <details class="sub-fold">
            <summary>{off.length} value{off.length === 1 ? '' : 's'} SSE4 works out differently</summary>
            <ul>{#each off as d, i (i)}<li>{d.name}, {d.field}: about {pct(d.relative)} apart</li>{/each}</ul>
          </details>
        {/if}
        {#if v4.unclassified.length}
          <details class="sub-fold">
            <summary>{v4.unclassified.length} field{v4.unclassified.length === 1 ? '' : 's'} SSE4 keeps but does not use yet</summary>
            <ul>{#each v4.unclassified as u (u)}<li>{u}</li>{/each}</ul>
          </details>
        {/if}
        {#if v4.honestyMarks}
          <p class="sub">{v4.honestyMarks === 1 ? 'One place carries' : `${v4.honestyMarks} places carry`} a hand-set value SSE4 will mark as authored but impossible.</p>
        {/if}
        {#if v4.warnings.length}
          <details class="sub-fold">
            <summary>{v4.warnings.length} warning{v4.warnings.length === 1 ? '' : 's'}</summary>
            <ul>{#each v4.warnings as w, i (i)}<li>{w}</li>{/each}</ul>
          </details>
        {/if}
        <p class="hint left">SSE4 importer {v4.pin.importer}, built from SSE4 {v4.pin.sse4Commit.slice(0, 7)}.</p>
      {/if}
    </div>
    {/if}

    <div class="actions">
      <button class="plainbtn" onclick={reset}>Convert another</button>
    </div>
  </section>
{/if}

<!-- FOLDED AWAY BY DEFAULT. This is the answer to a question somebody asks once — usually after a
     conversion has surprised them — and leaving it open pushed the tool itself off the first screen.
     `<details>` rather than a scripted toggle: it opens without JavaScript, it is keyboard-operable
     and screen-reader-announced for free, and the browser finds the text inside it when someone hits
     Ctrl+F. -->
<details class="folded">
  <summary><h2>What travels, and what does not</h2></summary>
  <div class="prose">
  <p>
    A conversion carries <strong>numbers and hierarchy</strong>: masses, radii, orbits, rotation and
    tilt, interior composition, atmospheres, oceans, rings, and what orbits what. It does not carry
    textures, 3D models, photographs, procedural surface seeds or render settings — the receiving
    program draws the system from its own art. That is the scope on purpose, not a gap: the data file
    is the part that means the same thing in all three programs.
  </p>
  <p>
    Each format then loses its own things, and the tool tells you which applied to your file rather
    than converting quietly. <strong>Universe Sandbox</strong> stores no parent for anything, so the
    hierarchy is worked out from each body's position and velocity rather than read; ring particles
    are summarised into a ring, a belt of them round a star becomes a belt, and bodies on escape
    trajectories are left out rather than forced onto an orbit they are not on.
    <strong>SpaceEngine</strong> states its orbits and parents outright, so that side is close to
    one-for-one, though ocean coverage is not something the format records.
    <strong>Star System Explorer</strong> carries ships, stations, Lagrange points, tags and GM notes
    that the other two have no equivalent for, and those stay behind.
  </p>

  <h2>It does no physics, deliberately</h2>
  <p>
    This tool converts; it does not simulate. Star System Explorer works out temperatures, albedo,
    climate and classification itself when a system arrives, so doing any of that here would only
    produce numbers the engine immediately replaces. What you export carries what your source file
    actually stated — no more, and nothing invented.
  </p>
  </div>
</details>

<style>
  strong { color: var(--ink); font-weight: 600; }
  .pixel-title { line-height: 0; margin: 4px 0 18px; color: var(--ink); }

  .drop {
    border: 1.6px dashed var(--frame); border-radius: var(--radius);
    padding: 38px 24px; text-align: center; background: var(--panel);
    transition: border-color var(--quick) var(--ease), background var(--quick) var(--ease);
  }
  .drop.dragging { border-color: var(--accent); background: var(--panel-2); }
  .drop-title { margin: 0 0 14px; color: var(--ink-dim); }
  .hint { font-size: 0.82rem; color: var(--ink-faint); margin: 14px 0 0; }
  .dataonly { margin: 12px auto 0 !important; max-width: 52ch; font-size: 0.86rem; color: var(--ink-dim) !important; }
  .hint.left { text-align: left; margin: 8px 0 0; }
  .browse input { display: none; }
  .browse .cta { cursor: pointer; }

  .problem {
    margin: 16px 0 0; padding: 12px 14px; border-radius: var(--radius);
    background: var(--panel); border-left: 3px solid var(--bad);
    color: var(--bad); font-size: 0.94rem;
  }

  .step { margin: 24px 0 0; }
  .step h2 { margin: 0 0 4px; }
  .sub { margin: 0; color: var(--ink-dim); font-size: 0.94rem; }

  .field { margin: 20px 0 0; }
  .label { display: block; color: var(--ink-dim); font-size: 0.9rem; margin-bottom: 8px; }
  .field input[type='range'] { width: 100%; accent-color: var(--accent); }
  .ends { display: flex; justify-content: space-between; font-size: 0.78rem; color: var(--ink-faint); margin-top: 2px; }

  .choices { display: flex; flex-wrap: wrap; gap: 8px; }
  .choice {
    background: var(--panel); border: 1px solid var(--edge); border-radius: var(--radius);
    color: var(--ink-dim); padding: 6px 12px; font: inherit; font-size: 0.9rem; cursor: pointer;
  }
  .choice:hover { border-color: var(--frame); color: var(--ink); }
  .choice.on { border-color: var(--frame); background: var(--ink); color: var(--accent-ink); }

  .actions { margin: 22px 0 0; display: flex; align-items: center; gap: 14px; flex-wrap: wrap; }
  button.cta { border: 0; font: inherit; font-weight: 600; cursor: pointer; }
  button.cta:disabled { opacity: 0.6; cursor: default; }
  .plainbtn { background: none; border: 0; color: var(--ink-faint); font: inherit; font-size: 0.9rem; cursor: pointer; text-decoration: underline; }
  .plainbtn:hover { color: var(--ink-dim); }

  .outputs { margin: 8px 0 0; display: flex; flex-wrap: wrap; align-items: center; gap: 12px 16px; }
  .outputs .cta { cursor: pointer; }

  .opt { margin: 16px 0 0; display: flex; gap: 9px; align-items: flex-start; font-size: 0.92rem; color: var(--ink-dim); cursor: pointer; }
  .opt input { margin-top: 3px; accent-color: var(--accent); }
  .opt em { color: var(--ink-faint); font-style: normal; }

  .notes { margin: 18px 0 0; }
  .notes ul { margin: 6px 0 0; padding-left: 20px; color: var(--ink-dim); font-size: 0.92rem; }
  .notes li { margin-bottom: 5px; }

  .sky { margin: 18px 0 0; }
  .sky h2 { margin: 0 0 4px; }
  .sky .more { margin-top: 8px; font-size: 0.9rem; color: var(--ink-faint); }
  .skyform { margin: 14px 0 0; display: flex; gap: 10px; flex-wrap: wrap; }
  .skyform input {
    flex: 1 1 220px; min-width: 0;
    background: var(--bg); border: 1px solid var(--frame); border-radius: var(--radius);
    color: var(--ink); font: inherit; padding: 8px 12px;
  }
  .skyform input:focus { outline: none; border-color: var(--accent); }
  .skyform button.cta { cursor: pointer; }
  .skynote { margin: 12px 0 0; color: var(--ink-dim); font-size: 0.92rem; }
  .sky-choices { margin: 10px 0 0; }
  .choice .why { margin-left: 6px; }
  .choice:disabled { opacity: 0.5; cursor: default; }

  .skyfrom {
    margin: 18px 0 0; padding: 12px 14px; border-radius: var(--radius);
    background: var(--bg); border-left: 3px solid var(--accent);
  }
  .skyfrom p { margin: 0; color: var(--ink-dim); font-size: 0.92rem; }
  .skyfrom p + p { margin-top: 6px; }

  .howtos { margin: 18px 0 0; display: grid; gap: 10px; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); }
  .howto { background: var(--panel); border: 1px solid var(--edge); border-radius: var(--radius); padding: 12px 14px; }
  .howto summary { cursor: pointer; color: var(--ink-dim); font-size: 0.94rem; }
  .howto summary:hover { color: var(--ink); }
  .howto ol { margin: 10px 0 0; padding-left: 20px; color: var(--ink-dim); font-size: 0.9rem; }
  .howto li { margin-bottom: 6px; }
  .howto p { margin: 10px 0 0; font-size: 0.9rem; }

  .sub-fold { margin: 16px 0 0; font-size: 0.92rem; }
  .sub-fold summary { cursor: pointer; color: var(--ink-dim); }
  .sub-fold summary:hover { color: var(--ink); }
  .sub-fold ul { margin: 8px 0 0; padding-left: 20px; color: var(--ink-dim); }
  .sub-fold li { margin-bottom: 5px; }
  .why { color: var(--ink-faint); }
  .v4 { margin: 22px 0 0; padding-top: 14px; border-top: 1px solid var(--edge); }
  .v4 .sub { margin: 0 0 10px; }

  .folded { margin: 40px 0 0; border-top: 1px solid var(--edge); padding-top: 14px; }
  .folded summary { cursor: pointer; list-style-position: outside; color: var(--ink-dim); }
  .folded summary:hover { color: var(--ink); }
  .folded summary h2 { display: inline; font-size: 1.05rem; }
  .folded .prose { margin: 14px 0 0; }
  .folded .prose h2 { margin-top: 26px; font-size: 1rem; }
</style>
