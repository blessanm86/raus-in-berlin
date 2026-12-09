import assert from 'node:assert/strict';
import { productionIndexing, robotsText, sitemapXml } from '../src/lib/site-policy.ts';
import { assertStaticProgramme } from '../../../scripts/static-programme.mjs';
import { cp, mkdir, readFile, readdir, rm } from 'node:fs/promises';

// Keep the complete local build for archived-design regression checks, and publish
// only the reviewed public routes and assets.
const app = new URL('../', import.meta.url);
const source = new URL('dist/', app);
const output = new URL('dist-hosted/', app);
const html = await readFile(new URL('index.html', source), 'utf8');
const indexable = productionIndexing(process.env.WEB_DEPLOY_TARGET);
assert.match(
  html,
  indexable ? /content="index,follow,max-image-preview:large"/ : /content="noindex,follow"/,
  'HTML indexing policy must match the deployment target',
);
assert.equal(await readFile(new URL('robots.txt', source), 'utf8'), robotsText(indexable));
assert.equal(await readFile(new URL('sitemap.xml', source), 'utf8'), sitemapXml(indexable));
assert.match(await readFile(new URL('404.html', source), 'utf8'), /content="noindex,follow"/);
assert.match(html, /data-generated-at="[^"]+"/, 'Homepage must identify its real-data freshness');
assert.doesNotMatch(
  html,
  /Fictional volume test|Demo data · fictional events/,
  'Fictional fallback must not ship',
);
assertStaticProgramme(html);
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
const publicFiles = [
  'index.html',
  '404.html',
  'robots.txt',
  'sitemap.xml',
  'social-card.png',
  'favicon.svg',
  '_astro',
  'programme',
  'status',
];
for (const path of publicFiles) {
  await cp(new URL(path, source), new URL(path, output), { recursive: true, dereference: false });
}
const files = await readdir(output, { recursive: true, withFileTypes: true });
for (const file of files)
  assert(!file.isSymbolicLink(), 'Deployment artifacts must not contain symlinks');
assert.deepEqual((await readdir(output)).sort(), publicFiles.sort());
console.log(
  'Static hosting artifact prepared: real-data homepage, programme chunks and fallback, collection status, crawl metadata, social card, 404, compiled assets and favicon; no experiment routes, Storybook or collector state.',
);
