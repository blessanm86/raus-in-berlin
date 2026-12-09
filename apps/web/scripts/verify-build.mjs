import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { exampleProgramme } from '../src/data/example-programme.ts';
import { snapshotToCatalogue } from '../src/lib/public-events.ts';
import { productionIndexing, robotsText, sitemapXml } from '../src/lib/site-policy.ts';
import { eventDay, programmeBatchEnd, PROGRAMME_BATCH_SIZE } from '../src/lib/programme-batches.ts';

const appRoot = new URL('../', import.meta.url);
const read = (path) => readFile(new URL(path, appRoot), 'utf8');
const catalogue = JSON.parse(await read('src/data/mock-events.json'));
const html = await read('dist/experiments/ticket-wall/index.html');
const files = await readdir(new URL('dist/', appRoot), { recursive: true });

assert.match(html, /<html[^>]+lang="en"/);
assert.match(html, /<meta[^>]+name="description"/);
assert.match(html, /<meta[^>]+name="robots"[^>]+content="noindex,follow"/);
assert.match(html, /Sample events, not live listings/);
assert.equal((html.match(/<h1\b/g) ?? []).length, 1);
assert.equal((html.match(/<article\b/g) ?? []).length, catalogue.events.length);
assert.equal((html.match(/<time\b/g) ?? []).length, catalogue.events.length);

const escapeHtml = (value) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#x27;');
let previous = -1;
for (const event of [...catalogue.events].sort(
  (a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt),
)) {
  const position = html.indexOf(escapeHtml(event.name));
  assert(position > previous, `Missing or misordered event: ${event.name}`);
  assert(html.includes(escapeHtml(event.venue)), `Missing venue: ${event.venue}`);
  assert(html.includes(event.startsAt), `Missing machine-readable date: ${event.name}`);
  previous = position;
}

assert.doesNotMatch(html, /<script\b|<astro-island\b|<button\b|<iframe\b/i);
// Astro may emit an unused renderer chunk; the baseline must never request it.
assert.doesNotMatch(html, /<link\b[^>]*href=["'][^"']+\.(?:m?js|cjs)(?:[?"'])/i);
assert.doesNotMatch(html, /\son[a-z]+\s*=|javascript:/i);
assert(
  !files.some((file) => file.startsWith('reference/') || file === 'index.json'),
  'Storybook reference leaked into the public site',
);
const css = (
  await Promise.all(
    files.filter((file) => file.endsWith('.css')).map((file) => read(`dist/${file}`)),
  )
).join('\n');
assert(css.includes('.bg-paper'), 'Tailwind theme utilities were not generated');
assert(css.includes('.tw-event'), 'Ticket Wall component styles are missing');

const provenance = JSON.parse(await read('.storybook/reference/provenance.json'));
for (const [file, expected] of Object.entries(provenance.sha256)) {
  const bytes = await readFile(new URL(`.storybook/reference/${file}`, appRoot));
  assert.equal(
    createHash('sha256').update(bytes).digest('hex'),
    expected,
    `Original reference changed: ${file}`,
  );
}
console.log(
  `Archived Ticket Wall verified: ${catalogue.events.length} HTML events, Tailwind CSS, zero browser JavaScript, mock noindex, intact Storybook-only reference.`,
);

const experiment = await read('dist/experiments/impeccable/index.html');
const extra = JSON.parse(await read('src/data/impeccable-events.json'));
const experimentEvents = [...catalogue.events, ...extra].sort(
  (a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt),
);
assert.equal((experiment.match(/data-event-day=/g) ?? []).length, experimentEvents.length);
assert.equal((experiment.match(/<h1\b/g) ?? []).length, 1);
assert.match(experiment, /Fictional events/);
assert.match(experiment, /content="noindex,follow"/);
assert.doesNotMatch(experiment, /<astro-island\b|\son[a-z]+\s*=|javascript:/i);
previous = -1;
for (const event of experimentEvents) {
  const position = experiment.indexOf(escapeHtml(event.name));
  assert(
    position > previous,
    `Experimental event missing from initial HTML or misordered: ${event.name}`,
  );
  assert(experiment.includes(event.startsAt), `Experimental time missing: ${event.name}`);
  previous = position;
}
// Astro factors the shared filter into local ES modules once two routes use it.
// Check the entire referenced module graph, not just its tiny entry point.
async function filterPayload(page) {
  const scripts = [...page.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 1, 'Expected one progressive filtering entry point');
  assert.doesNotMatch(page, /<link\b[^>]*rel="modulepreload"/i);
  const modules = new Map();
  async function collect(reference, parent = 'https://build.test/') {
    assert(
      reference.startsWith('./') || reference.startsWith('/_astro/'),
      `Unexpected module reference: ${reference}`,
    );
    const url = new URL(reference, parent);
    assert(url.pathname.startsWith('/_astro/') && !url.search && !url.hash);
    const file = url.pathname.slice(1);
    assert(files.includes(file) && file.endsWith('.js'), `Missing local module: ${file}`);
    if (modules.has(file)) return;
    const source = await read(`dist/${file}`);
    modules.set(file, source);
    assert.doesNotMatch(source, /\bimport\s*\(/, 'Review dynamically loaded code before adding it');
    for (const dependency of source.matchAll(
      /\b(?:import|export)\b[^;]*?\bfrom\s*["'`]([^"'`]+)["'`]/g,
    ))
      await collect(dependency[1], url);
  }
  const src = scripts[0][0].match(/\bsrc="([^"]+)"/);
  if (src) {
    assert.equal(scripts[0][1], '');
    await collect(src[1]);
  } else modules.set('inline', scripts[0][1]);
  const sources = [...modules.values()];
  const bytes = sources.reduce((total, source) => total + Buffer.byteLength(source), 0);
  assert(bytes > 0 && bytes < 8_000, `Filtering payload exceeded budget: ${bytes} bytes`);
  return { source: sources.join('\n'), bytes };
}
const payload = await filterPayload(experiment);
assert(
  files.some((file) => file.includes('figtree-latin-wght-normal') && file.endsWith('.woff2')),
  'Self-hosted Figtree is missing',
);
console.log(
  `Impeccable experiment verified: ${experimentEvents.length} initial HTML events, no hydration, ${payload.bytes} byte local filter payload, local font.`,
);

const afterDark = await read('dist/experiments/after-dark/index.html');
assert.match(afterDark, /class="ip-programme nd-programme"/);
assert.match(afterDark, /Good nights\. Zero excuses\./);
assert.match(afterDark, /content="noindex,follow"/);
assert.equal((afterDark.match(/data-event-day=/g) ?? []).length, experimentEvents.length);
assert.doesNotMatch(afterDark, /<astro-island\b|\son[a-z]+\s*=|javascript:/i);
for (const event of experimentEvents) {
  assert(
    afterDark.includes(escapeHtml(event.name)),
    `After Dark event missing from initial HTML: ${event.name}`,
  );
  assert(afterDark.includes(event.startsAt), `After Dark date missing: ${event.name}`);
}
const afterDarkPayload = await filterPayload(afterDark);
assert.equal(
  afterDarkPayload.source,
  payload.source,
  'Both experiments should share the same filtering behavior and payload',
);
assert(
  files.some((file) => file.includes('anton-latin-400-normal') && file.endsWith('.woff2')),
  'Local display font missing',
);
assert(!experiment.includes('nd-programme'), 'After Dark leaked into the quiet programme');
assert(!html.includes('nd-programme'), 'After Dark leaked into the homepage');
console.log(
  `After Dark verified: ${experimentEvents.length} initial HTML events, shared tiny script, local Anton and isolated appearance.`,
);

const busy = JSON.parse(await read('src/data/busy-weekend.json'));
assert.equal(busy.events.length, 150);
assert.equal(
  new Set(busy.events.map((event) => event.id)).size,
  150,
  'Volume fixture IDs must be unique',
);
const dayCounts = Object.values(
  Object.groupBy(busy.events, (event) => event.startsAt.slice(0, 10)),
).map((events) => events.length);
assert.deepEqual(
  dayCounts,
  [50, 50, 50],
  'Volume test must include fifty events on each of three dates',
);
for (const route of ['after-dark-refined', 'ticket-wall-refined']) {
  const page = await read(`dist/experiments/${route}/index.html`);
  assert.match(page, /Fictional volume test/);
  assert.match(page, /content="noindex,follow"/);
  assert.equal((page.match(/<h1\b/g) ?? []).length, 1);
  assert.equal((page.match(/data-day-group/g) ?? []).length, 3);
  assert.equal((page.match(/data-event-day=/g) ?? []).length, 150);
  assert.equal((page.match(/<article\b/g) ?? []).length, route === 'ticket-wall-refined' ? 150 : 0);
  assert.doesNotMatch(page, /<astro-island\b|\son[a-z]+\s*=|javascript:/i);
  let previousEvent = -1;
  for (const event of busy.events) {
    const position = page.indexOf(escapeHtml(event.name), previousEvent + 1);
    assert(position > previousEvent, `${route} missing or misordered event: ${event.name}`);
    assert(page.includes(event.startsAt), `${route} missing machine-readable date: ${event.name}`);
    previousEvent = position;
  }
  assert.equal(
    (await filterPayload(page)).source,
    payload.source,
    `${route} added browser behavior beyond the shared filters`,
  );
}
assert(!afterDark.includes('vr-programme'), 'Refinement leaked into the earlier After Dark route');
assert(!html.includes('vr-programme'), 'Refinement leaked into the homepage');
console.log(
  'Both refinements verified: 150 initial HTML events, fifty per day, original routes preserved and identical small filter modules.',
);

const home = await read('dist/index.html');
const status = await read('dist/status/index.html');
assert.match(home, /<footer[^>]*>[\s\S]*?<a href="\/status">Collection status<\/a>/);
assert.match(status, /<h1[^>]*>Collection status<\/h1>/);
assert.match(status, /content="noindex,follow"/);
assert.doesNotMatch(status, /Fixture data/);
if (!process.env.PUBLIC_SNAPSHOT_DIR) {
  assert.match(status, /Status history is unavailable/);
  assert.doesNotMatch(status, /<astro-island\b|Weekly collection succeeded/);
}
assert.match(home, /class="wg-programme"/);
assert.match(home, /content="#191917"/);
assert.doesNotMatch(home, /Fictional volume test|Demo data · fictional events|All sample events/);
assert.doesNotMatch(home, />Listings saved|<summary>Coverage:/);
assert.match(
  home,
  productionIndexing(process.env.WEB_DEPLOY_TARGET)
    ? /content="index,follow,max-image-preview:large"/
    : /content="noindex,follow"/,
);
assert.equal(
  await read('dist/robots.txt'),
  robotsText(productionIndexing(process.env.WEB_DEPLOY_TARGET)),
);
assert.equal(
  await read('dist/sitemap.xml'),
  sitemapXml(productionIndexing(process.env.WEB_DEPLOY_TARGET)),
);
const missing = await read('dist/404.html');
assert.match(missing, /content="noindex,follow"/);
assert.match(missing, /href="\/">Browse upcoming events/);
assert.doesNotMatch(missing, /rel="canonical"/);
for (const [, structured] of home.matchAll(
  /<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g,
)) {
  assert.doesNotMatch(
    structured,
    /"@type"\s*:\s*"Event"/,
    'Event rich-result markup is not eligible on this multi-event list',
  );
}
assert.match(home, /property="og:type" content="website"/);
assert.match(home, /property="og:image" content="https:\/\/rausinberlin\.de\/social-card\.png"/);
assert.match(home, /name="twitter:card" content="summary_large_image"/);
const card = await readFile(new URL('dist/social-card.png', appRoot));
assert.equal(card.subarray(1, 4).toString(), 'PNG');
assert.equal(card.readUInt32BE(16), 1200);
assert.equal(card.readUInt32BE(20), 630);
assert.equal((home.match(/<h1\b/g) ?? []).length, 1);
const renderedAt = home.match(/data-rendered-at="([^"]+)"/)?.[1];
assert(renderedAt, 'Build must expose its frozen projection time');
let sourceSnapshot;
if (process.env.PUBLIC_SNAPSHOT_DIR) {
  const readPublicFile = (file) => readFile(join(process.env.PUBLIC_SNAPSHOT_DIR, file));
  const sourceBytes = await readPublicFile('events.public.json');
  sourceSnapshot = JSON.parse(sourceBytes);
  const provenance = JSON.parse(await readPublicFile('events.public.provenance.json'));
  assert.equal(createHash('sha256').update(sourceBytes).digest('hex'), provenance.sha256);
  assert.equal(sourceSnapshot.events.length, provenance.eventCount);
  assert.equal(sourceSnapshot.notices.length, provenance.notices);
} else {
  sourceSnapshot = exampleProgramme(renderedAt);
}
const real = snapshotToCatalogue(sourceSnapshot, renderedAt);
const programmeElement = home.match(/<div\b[^>]*\sdata-programme(?=[\s>])[^>]*>/)?.[0];
assert.equal(
  programmeElement?.match(/\sdata-generated-at="([^"]+)"/)?.[1],
  sourceSnapshot.generatedAt,
  'The homepage programme freshness marker must match the published snapshot timestamp',
);
const jsonBlock = home.match(/<script[^>]*data-programme-data[^>]*>([\s\S]*?)<\/script>/)?.[1];
assert(jsonBlock, 'Searchable public programme is required');
assert(Buffer.byteLength(home) < 300_000, 'Initial homepage HTML must stay below 300 KB');
const inline = JSON.parse(jsonBlock);
assert.deepEqual(
  Object.keys(inline).sort(),
  ['indexPath', 'initial'],
  'Keep search rows out of HTML',
);
const { initial, indexPath } = inline;
async function readProgrammeFile(path) {
  assert.match(path, /^\/programme\/[a-f0-9]{16}\.json$/);
  const json = await read(`dist${path}`);
  assert.equal(
    path,
    `/programme/${createHash('sha256').update(json).digest('hex').slice(0, 16)}.json`,
  );
  return JSON.parse(json);
}
const index = await readProgrammeFile(indexPath);
const initialCount = programmeBatchEnd(real.events, PROGRAMME_BATCH_SIZE, eventDay);
assert.deepEqual(initial, real.events.slice(0, initialCount));
assert.equal((home.match(/data-event-day=/g) ?? []).length, initialCount);
const delivered = [];
const paths = [];
for (const [path, rows] of index) {
  let events = initial;
  if (delivered.length === 0) assert.equal(path, null);
  else {
    events = await readProgrammeFile(path);
    paths.push(path.slice(1));
    assert.notEqual(delivered.at(-1).day, events[0].day, 'A date group must not straddle chunks');
  }
  const expectedEnd = programmeBatchEnd(
    real.events,
    delivered.length + PROGRAMME_BATCH_SIZE,
    eventDay,
  );
  assert.equal(events.length, expectedEnd - delivered.length, 'One date-complete batch per chunk');
  assert.deepEqual(
    rows,
    events.map((event) => [
      event.day,
      event.endDay === event.day ? null : event.endDay,
      `${event.name} ${event.venue}`,
      event.venueIds,
      event.tags.flatMap((tag) => (tag.startsWith('type:') ? [tag.slice(5)] : [])),
      event.tags.flatMap((tag) => (tag.startsWith('genre:') ? [tag.slice(6)] : [])),
    ]),
  );
  delivered.push(...events);
}
assert.deepEqual(
  delivered,
  real.events,
  'Initial and later payloads must match the validated public projection',
);
assert.deepEqual(
  files.filter((file) => /^programme\/.*\.json$/.test(file)).sort(),
  [indexPath.slice(1), ...paths].sort(),
  'No unreferenced programme files',
);
const fallback = await read('dist/programme/index.html');
assert.match(fallback, /data-nojs-programme/);
assert.match(fallback, /content="noindex,follow"/);
assert.doesNotMatch(fallback, /<astro-island\b|\son[a-z]+\s*=|javascript:/i);
const tracker = 'https://cloud.umami.is/script.js';
for (const file of files.filter((file) => file.endsWith('.html'))) {
  const tracks =
    productionIndexing(process.env.WEB_DEPLOY_TARGET) &&
    (file === 'index.html' || file === 'programme/index.html');
  assert.equal((await read(`dist/${file}`)).includes(tracker), tracks, `Analytics scope: ${file}`);
}
if (paths.length)
  assert.match(home, /<noscript>[\s\S]*?<a href="\/programme\/">Browse the full programme/);
assert.equal((fallback.match(/data-event-day=/g) ?? []).length, real.events.length);
assert.equal(
  (fallback.match(/data-day-group/g) ?? []).length,
  new Set(real.events.map((e) => e.day)).size,
);
assert.doesNotMatch(home, /\son[a-z]+\s*=|javascript:/i);
assert.equal(
  (home.match(/<astro-island\b/g) ?? []).length,
  1,
  'Only the filter controls may hydrate',
);
assert(
  home.indexOf('</astro-island>') < home.indexOf('data-event-id='),
  'Events must remain outside the hydrated island',
);
assert.match(home, /component-export="LiveProgrammeFilters"/);
assert.match(home, /data-venue-ids=/);
assert.match(home, /data-end-day=/);
assert.doesNotMatch(
  home,
  /tw-event|wt-programme|nd-programme|vr-programme|Compare designs|captureHash|budget-ledger|\.local\//,
);
for (const event of real.events) {
  assert(
    fallback.includes(escapeHtml(event.name)) && fallback.includes(escapeHtml(event.venue)),
    `Real event missing from fallback HTML: ${event.id}`,
  );
  assert(fallback.includes(`data-event-id="${event.id}"`));
  const primary = event.sourceLinks[0];
  if (primary)
    assert(fallback.includes(escapeHtml(primary.url)), `Primary venue link missing: ${event.id}`);
}
assert.doesNotMatch(
  home,
  /data-filters(?:\s|=)/,
  'Old placeholder filters must not ship on the homepage',
);
console.log(
  `${process.env.PUBLIC_SNAPSHOT_DIR ? 'Verified Blob snapshot' : 'Synthetic programme'}: ${Buffer.byteLength(home)} bytes, ${initialCount} inline rows, ${paths.length} chunks, ${real.events.length} searchable events and complete no-JS fallback.`,
);

assert.doesNotMatch(home, /wg-event-details|Status N\/A|>Event details<|>Tickets(?: \d+)?</);
assert(!real.events.some((e) => e.statusLabels.some((label) => label.startsWith('Status '))));

const homeCss = (
  await Promise.all(
    [...home.matchAll(/<link\b[^>]*href="(\/_astro\/[^" ]+\.css)"/g)].map((match) =>
      read(`dist${match[1]}`),
    ),
  )
).join('\n');
assert(homeCss.includes('.wg-programme'), 'Adopted component styles missing');
assert(
  !homeCss.includes('.tw-event') &&
    !homeCss.includes('.nd-programme') &&
    !homeCss.includes('.wt-programme'),
  'Archived design CSS leaked into the homepage',
);

// BLE-177: active routes carry the current brand; frozen references stay hash-bound above.
for (const file of files.filter((file) => file.endsWith('.html'))) {
  const page = await read(`dist/${file}`);
  assert.doesNotMatch(
    page,
    /was geht,? berlin\?|wasgehtberlin|was-geht-berlin/i,
    `Old brand in ${file}`,
  );
  assert.match(page, /<meta property="og:site_name" content="Raus in Berlin"/);
}
assert.match(home, /<title>Raus in Berlin — Concerts, theatre, comedy &amp; more<\/title>/);
assert.match(home, /aria-label="Raus in Berlin Home"/);
assert.match(home, /raus<span> in<\/span><br\s*\/>berlin/);
assert.match(await read('astro.config.mjs'), /site: 'https:\/\/rausinberlin\.de'/);
console.log(
  'Rebrand verified across all built routes, accessible home wordmark, social metadata and production site setting.',
);

// BLE-174: production and preview builds identify the same owned apex origin.
assert.match(home, /<link rel="canonical" href="https:\/\/rausinberlin\.de\/"/);
assert.match(home, /<meta property="og:url" content="https:\/\/rausinberlin\.de\/"/);
