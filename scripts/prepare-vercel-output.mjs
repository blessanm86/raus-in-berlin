import assert from 'node:assert/strict';
import {
  productionIndexing,
  SITE_ORIGIN,
  robotsText,
  sitemapXml,
} from '../apps/web/src/lib/site-policy.ts';
import { homepageReleaseSha } from './ci/public-homepage.mjs';
import { assertStaticProgramme } from './static-programme.mjs';
import { createHash } from 'node:crypto';
import { cp, lstat, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const publicFiles = [
  '404.html',
  'favicon.svg',
  'index.html',
  'robots.txt',
  'sitemap.xml',
  'social-card.png',
];
const statusPage = 'status/index.html';
const extensions = new Set([
  '.js',
  '.css',
  '.woff',
  '.woff2',
  '.svg',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.avif',
  '.ico',
]);

// Package reviewed hosting files and the allowlisted private scheduler only.
export async function prepareVercelOutput({
  source,
  destination,
  config,
  sha,
  deploymentTarget = process.env.WEB_DEPLOY_TARGET,
}) {
  const indexable = productionIndexing(deploymentTarget);
  source = resolve(source);
  destination = resolve(destination);
  assert.match(sha, /^[a-f0-9]{40}$/, 'A full source commit SHA is required');
  const overlap = (a, b) =>
    a === b || (!relative(a, b).startsWith('..') && !relative(a, b).startsWith('/'));
  assert(
    !overlap(source, destination) && !overlap(destination, source),
    'Source and deployment directories must be separate',
  );
  assert(!(await lstat(source)).isSymbolicLink(), 'Artifact root must not be a symlink');
  assert.deepEqual(
    (await readdir(source)).sort(),
    ['_astro', 'programme', 'status', ...publicFiles].sort(),
  );
  const files = [];
  async function inspect(path = '') {
    for (const name of await readdir(join(source, path))) {
      const file = join(path, name);
      const info = await lstat(join(source, file));
      assert(!info.isSymbolicLink(), 'Static artifacts must not contain symlinks');
      if (info.isDirectory()) {
        assert(
          file === 'programme' ||
            file === 'status' ||
            file === '_astro' ||
            file.startsWith('_astro/'),
        );
        await inspect(file);
      } else {
        assert(info.isFile(), 'Only regular static files are deployable');
        assert(
          publicFiles.includes(file) ||
            file === statusPage ||
            (file.startsWith('_astro/') && extensions.has(extname(file))) ||
            /^programme\/(?:index\.html|[a-f0-9]{16}\.json)$/.test(file),
          `Unexpected static file: ${file}`,
        );
        files.push(file);
      }
    }
  }
  await inspect();
  const html = await readFile(join(source, 'index.html'), 'utf8');
  assert.equal(
    homepageReleaseSha(html),
    sha,
    'Homepage release marker must match the packaged source commit',
  );
  assertStaticProgramme(html);
  assert.match(
    html,
    indexable ? /content="index,follow,max-image-preview:large"/ : /content="noindex,follow"/,
    'HTML policy must match deployment target',
  );
  assert.equal(await readFile(join(source, 'robots.txt'), 'utf8'), robotsText(indexable));
  assert.equal(await readFile(join(source, 'sitemap.xml'), 'utf8'), sitemapXml(indexable));
  assert.match(await readFile(join(source, '404.html'), 'utf8'), /content="noindex,follow"/);
  assert.match(
    await readFile(join(source, 'programme/index.html'), 'utf8'),
    /content="noindex,follow"/,
  );
  assert.match(await readFile(join(source, statusPage), 'utf8'), /content="noindex,follow"/);
  const routes = (config.headers ?? []).map((rule) => {
    assert.equal(rule.source, '/(.*)', 'Review new header patterns before packaging');
    assert(
      !rule.headers.some((header) => header.key.toLowerCase() === 'x-robots-tag'),
      'Indexing headers must be generated from the deployment target',
    );
    return {
      src: rule.source,
      headers: Object.fromEntries(rule.headers.map((h) => [h.key, h.value])),
      continue: true,
    };
  });
  // Production aliases retain HTTP noindex even when they share indexable main HTML.
  const noindex = { 'X-Robots-Tag': 'noindex, follow' };
  routes.push(
    indexable
      ? {
          src: '/(.*)',
          missing: [{ type: 'host', value: { eq: new URL(SITE_ORIGIN).host } }],
          headers: noindex,
          continue: true,
        }
      : { src: '/(.*)', headers: noindex, continue: true },
  );
  const checksums = {};
  for (const file of files.sort()) {
    const checksum = createHash('sha256')
      .update(await readFile(join(source, file)))
      .digest('hex');
    checksums[file] = checksum;
    const chunk = /^programme\/([a-f0-9]{16})\.json$/.exec(file);
    if (chunk) {
      assert.equal(
        chunk[1],
        checksum.slice(0, 16),
        `Programme chunk name must match content: ${file}`,
      );
      // Enumerate the packaged files: a removed hash must never inherit this header.
      routes.push({
        src: `^/programme/${chunk[1]}\\.json$`,
        headers: { 'Cache-Control': 'public, max-age=31536000, immutable' },
        continue: true,
      });
    }
  }
  routes.push(
    { src: '^/index\\.html$', headers: { Location: '/' }, status: 308 },
    { src: '^/404\\.html$', headers: noindex, dest: '/404.html', status: 404 },
    { src: '^/$', dest: '/index.html' },
    { src: '^/programme/?$', dest: '/programme/index.html' },
    { src: '^/status/?$', dest: `/${statusPage}` },
    { handle: 'filesystem' },
    {
      src: '^/programme/[a-f0-9]{16}\\.json$',
      headers: { ...noindex, 'Cache-Control': 'no-store' },
      dest: '/404.html',
      status: 404,
    },
    { src: '/(.*)', headers: noindex, dest: '/404.html', status: 404 },
  );
  const output = { version: 3, routes };
  const functionFiles = {};
  if (indexable && config.schedules) {
    const schedule = config.schedules['weekly-collection'];
    const handler = 'api/weekly-collection.mjs';
    const functionId = 'api/weekly-collection';
    const experimentalTriggers = [{ type: 'schedule/v1beta' }];
    assert.deepEqual(Object.keys(config.schedules), ['weekly-collection']);
    assert.equal(schedule.function, functionId);
    assert(!('path' in schedule) && !('topic' in schedule), 'Weekly collection must be private');
    assert.deepEqual(config.functions[handler].experimentalTriggers, experimentalTriggers);
    output.schedules = config.schedules;
    const dir = `functions/${functionId}.func`;
    functionFiles[`${dir}/.vc-config.json`] = JSON.stringify({
      runtime: 'nodejs22.x',
      handler,
      launcherType: 'Nodejs',
      maxDuration: 30,
      experimentalTriggers,
    });
    for (const file of [handler, 'scripts/collection/weekly-collection.mjs'])
      functionFiles[`${dir}/${file}`] = await readFile(join(root, file));
  }
  // Complete validation precedes replacing this operation's generated deployment directory.
  await rm(destination, { recursive: true, force: true });
  await mkdir(join(destination, '.vercel/output/static'), { recursive: true });
  await cp(source, join(destination, '.vercel/output/static'), {
    recursive: true,
    dereference: false,
  });
  await writeFile(
    join(destination, '.vercel/output/config.json'),
    JSON.stringify(output, null, 2) + '\n',
  );
  const functionChecksums = {};
  for (const [file, contents] of Object.entries(functionFiles)) {
    const path = join(destination, '.vercel/output', file);
    await mkdir(resolve(path, '..'), { recursive: true });
    await writeFile(path, contents);
    functionChecksums[file] = createHash('sha256').update(contents).digest('hex');
  }
  await writeFile(
    join(destination, 'release.json'),
    JSON.stringify(
      { sha, deploymentTarget: indexable ? 'production' : 'preview', checksums, functionChecksums },
      null,
      2,
    ) + '\n',
  );
  return { sha, files: files.length };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assert(process.argv[2], 'Supply a separate generated deployment directory');
  const result = await prepareVercelOutput({
    source: join(root, 'apps/web/dist-hosted'),
    destination: process.argv[2],
    config: JSON.parse(await readFile(join(root, 'vercel.json'), 'utf8')),
    sha: process.env.RELEASE_SHA,
  });
  console.log(JSON.stringify(result));
}
