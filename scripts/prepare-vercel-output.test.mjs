import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { productionIndexing } from '../apps/web/src/lib/site-policy.ts';
import { prepareVercelOutput as packageOutput } from './prepare-vercel-output.mjs';
const sha = 'a'.repeat(40);
const config = {};
const vercelConfig = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));
const chunk = '/programme/4f53cda18c2baa0c.json'; // SHA-256 prefix of []
const homepageHead = `<!doctype html><html><head><meta charset="utf-8"><meta name="release-sha" content="${sha}"><meta name="robots" content="noindex,follow"></head>`;
const prepareVercelOutput = (args) => packageOutput({ deploymentTarget: 'preview', ...args });
async function fixture(run) {
  const root = await mkdtemp(join(tmpdir(), 'raus-output-'));
  const source = join(root, 'source');
  const destination = join(root, 'deploy');
  try {
    await mkdir(join(source, '_astro'), { recursive: true });
    await mkdir(join(source, 'programme'));
    await mkdir(join(source, 'status'));
    await writeFile(
      join(source, 'programme/index.html'),
      '<html><meta name="robots" content="noindex,follow">Full programme</html>',
    );
    await writeFile(
      join(source, 'status/index.html'),
      '<html><meta name="robots" content="noindex,follow">Collection status</html>',
    );
    await writeFile(join(source, chunk), '[]');
    await writeFile(
      join(source, 'index.html'),
      `${homepageHead}<body data-generated-at="2026-11-17T08:00:00.000Z"></body></html>`,
    );
    await writeFile(join(source, 'favicon.svg'), '<svg/>');
    await writeFile(
      join(source, '404.html'),
      '<html><meta name="robots" content="noindex,follow">Page not found</html>',
    );
    await writeFile(join(source, 'robots.txt'), 'User-agent: *\nAllow: /\n');
    await writeFile(
      join(source, 'sitemap.xml'),
      '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>\n',
    );
    await writeFile(join(source, 'social-card.png'), 'reviewed public card');
    await writeFile(join(source, '_astro/app.js'), 'export {};');
    await run({ source, destination, root });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
test('packages only static files with source/checksum identity, noindex and explicit 404', async () =>
  fixture(async ({ source, destination }) => {
    const result = await prepareVercelOutput({ source, destination, config: vercelConfig, sha });
    assert.equal(result.files, 10);
    const release = JSON.parse(await readFile(join(destination, 'release.json'), 'utf8'));
    assert.equal(release.sha, sha);
    assert.equal(Object.keys(release.checksums).length, 10);
    assert.equal(await readFile(join(destination, '.vercel/output/static', chunk), 'utf8'), '[]');
    const output = JSON.parse(
      await readFile(join(destination, '.vercel/output/config.json'), 'utf8'),
    );
    assert.equal(output.version, 3);
    assert.equal(output.schedules, undefined);
    await assert.rejects(
      readFile(
        join(destination, '.vercel/output/functions/api/weekly-collection.func/.vc-config.json'),
      ),
      { code: 'ENOENT' },
    );
    assert.equal(output.routes[0].headers['X-Robots-Tag'], 'noindex, follow');
    assert.equal(output.routes.at(-1).status, 404);
    const fallback = output.routes.find(
      (route) =>
        new RegExp(route.src).test('/programme/') && route.dest === '/programme/index.html',
    );
    assert(fallback && !new RegExp(fallback.src).test('/programme/master.json'));
    const status = output.routes.find(
      (route) => new RegExp(route.src).test('/status') && route.dest,
    );
    assert.equal(status.dest, '/status/index.html');
    assert(new RegExp(status.src).test('/status/'));
    assert(!new RegExp(status.src).test('/status/weekly-status.json'));
    assert.match(
      await readFile(join(destination, '.vercel/output/static', status.dest), 'utf8'),
      /Collection status/,
    );
  }));
test('only shipped content hashes are immutable and removed hashes are no-store 404s', async () =>
  fixture(async ({ source, destination }) => {
    await prepareVercelOutput({ source, destination, config, sha });
    const { routes } = JSON.parse(
      await readFile(join(destination, '.vercel/output/config.json'), 'utf8'),
    );
    const filesystem = routes.findIndex((route) => route.handle === 'filesystem');
    assert(filesystem >= 0);
    const caching = (path) =>
      routes.flatMap((route, i) =>
        route.headers?.['Cache-Control'] && new RegExp(route.src).test(path) ? [{ i, route }] : [],
      );
    const [hit, miss] = caching(chunk);
    assert(hit.i < filesystem && hit.route.continue);
    assert.equal(hit.route.headers['Cache-Control'], 'public, max-age=31536000, immutable');
    assert(miss.i > filesystem && miss.i < routes.length - 1);
    assert.equal(miss.route.status, 404);
    assert.equal(miss.route.dest, '/404.html');
    assert.equal(miss.route.headers['Cache-Control'], 'no-store');
    assert.deepEqual(caching('/programme/0000000000000000.json'), [miss]);
    for (const path of [
      '/',
      '/index.html',
      '/programme/',
      '/programme/index.html',
      '/programme/latest.json',
      '/404.html',
      chunk.replace('.', 'x'),
      chunk + '/extra',
    ]) {
      assert.deepEqual(caching(path), [], path);
    }
    await writeFile(join(source, chunk), '[1]');
    await assert.rejects(
      prepareVercelOutput({ source, destination, config, sha }),
      /name must match content/,
    );
  }));
test('refuses extra/private roots before replacing an existing artifact', async () =>
  fixture(async ({ source, destination }) => {
    await prepareVercelOutput({ source, destination, config, sha });
    const previous = await readFile(join(destination, 'release.json'), 'utf8');
    await writeFile(join(source, 'master.json'), 'private');
    await assert.rejects(prepareVercelOutput({ source, destination, config, sha }));
    assert.equal(await readFile(join(destination, 'release.json'), 'utf8'), previous);
  }));
test('does not package a homepage built for a different release', async () =>
  fixture(async ({ source, destination }) => {
    await assert.rejects(
      prepareVercelOutput({ source, destination, config, sha: 'b'.repeat(40) }),
      /Homepage release marker must match/,
    );
  }));
test('rejects symlinks, source maps, private asset files and directory overlap', async () =>
  fixture(async ({ source, destination, root }) => {
    await writeFile(join(root, 'secret'), 'sensitive');
    await symlink(join(root, 'secret'), join(source, '_astro/link.js'));
    await assert.rejects(prepareVercelOutput({ source, destination, config, sha }), /symlink/);
    await rm(join(source, '_astro/link.js'));
    for (const file of ['app.js.map', 'master.json', '.env']) {
      await writeFile(join(source, '_astro', file), 'not public');
      await assert.rejects(
        prepareVercelOutput({ source, destination, config, sha }),
        /Unexpected static file/,
      );
      await rm(join(source, '_astro', file));
    }
    for (const file of ['programme/master.json', 'status/weekly-status.json']) {
      await writeFile(join(source, file), 'not public');
      await assert.rejects(
        prepareVercelOutput({ source, destination, config, sha }),
        /Unexpected static file/,
      );
      await rm(join(source, file));
    }
    await assert.rejects(
      prepareVercelOutput({ source, destination: join(source, 'deploy'), config, sha }),
      /separate/,
    );
  }));
test('rejects unreviewed header patterns and missing source identity', async () =>
  fixture(async ({ source, destination }) => {
    await assert.rejects(
      prepareVercelOutput({ source, destination, config, sha: 'main' }),
      /commit SHA/,
    );
    await assert.rejects(
      prepareVercelOutput({
        source,
        destination,
        config: { headers: [{ source: '/private', headers: [] }] },
        sha,
      }),
      /header patterns/,
    );
    await assert.rejects(
      prepareVercelOutput({
        source,
        destination,
        config: {
          headers: [{ source: '/(.*)', headers: [{ key: 'X-Robots-Tag', value: 'noindex' }] }],
        },
        sha,
      }),
      /deployment target/,
    );
  }));

test('permits the reviewed controls island while refusing page hydration or hydrated events', async () =>
  fixture(async ({ source, destination }) => {
    const valid = `${homepageHead}<body data-generated-at="2026-11-17T08:00:00.000Z"><astro-island component-export="LiveProgrammeFilters" client="load"><div></div></astro-island><li data-event-id="event:1">Show</li></body></html>`;
    await writeFile(join(source, 'index.html'), valid);
    await prepareVercelOutput({ source, destination, config, sha });
    for (const invalid of [
      valid.replace('LiveProgrammeFilters', 'ProgrammePage'),
      valid.replace('client="load"', 'client="only"'),
      valid.replace('<div></div>', '<li data-event-id="1">Show</li>'),
      valid.replace('</astro-island>', '</astro-island><astro-island></astro-island>'),
    ]) {
      await writeFile(join(source, 'index.html'), invalid);
      await assert.rejects(prepareVercelOutput({ source, destination, config, sha }));
    }
  }));

test('only explicit production is indexable; aliases/404 stay noindex and /index.html redirects', async () =>
  fixture(async ({ source, destination }) => {
    const html = (await readFile(join(source, 'index.html'), 'utf8')).replace(
      'noindex,follow',
      'index,follow,max-image-preview:large',
    );
    await writeFile(join(source, 'index.html'), html);
    await writeFile(
      join(source, 'robots.txt'),
      'User-agent: *\nAllow: /\n\nSitemap: https://rausinberlin.de/sitemap.xml\n',
    );
    await writeFile(
      join(source, 'sitemap.xml'),
      '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://rausinberlin.de/</loc></url></urlset>\n',
    );
    await prepareVercelOutput({
      source,
      destination,
      config: vercelConfig,
      sha,
      deploymentTarget: 'production',
    });
    const output = JSON.parse(
      await readFile(join(destination, '.vercel/output/config.json'), 'utf8'),
    );
    const [aliases] = output.routes;
    const index = output.routes.find((route) => route.status === 308);
    const missing = output.routes.find((route) => route.src === '^/404\\.html$');
    assert.deepEqual(aliases.missing, [{ type: 'host', value: { eq: 'rausinberlin.de' } }]);
    assert.equal(aliases.headers['X-Robots-Tag'], 'noindex, follow');
    assert(new RegExp(aliases.src).test('/'));
    assert(new RegExp(index.src).test('/index.html'));
    assert(!new RegExp(index.src).test('/indexXhtml'));
    assert.equal(index.headers.Location, '/');
    assert.equal(missing.status, 404);
    assert.equal(missing.dest, '/404.html');
    assert.equal(output.routes.at(-1).status, 404);
    assert.equal(output.routes.at(-1).dest, '/404.html');
    assert.deepEqual(output.schedules, {
      'weekly-collection': {
        schedule: '0 8 * * 3',
        timezone: 'Europe/Berlin',
        function: 'api/weekly-collection',
      },
    });
    const dir = join(destination, '.vercel/output/functions/api/weekly-collection.func');
    const functionConfig = JSON.parse(await readFile(join(dir, '.vc-config.json'), 'utf8'));
    assert.deepEqual(functionConfig.experimentalTriggers, [{ type: 'schedule/v1beta' }]);
    const { default: handler } = await import(join(dir, functionConfig.handler));
    assert.equal(typeof handler, 'function');
    const release = JSON.parse(await readFile(join(destination, 'release.json'), 'utf8'));
    assert.equal(release.deploymentTarget, 'production');
    await assert.rejects(prepareVercelOutput({ source, destination, config, sha }), /HTML policy/);
    await assert.rejects(
      prepareVercelOutput({ source, destination, config, sha, deploymentTarget: 'prod' }),
      /Unknown WEB_DEPLOY_TARGET/,
    );
  }));

test('refuses mismatched sitemap/robots and unsafe missing-page policy before publishing', async () =>
  fixture(async ({ source, destination }) => {
    for (const [file, invalid] of [
      ['sitemap.xml', '<urlset><loc>https://preview.test/</loc></urlset>'],
      ['robots.txt', 'User-agent: *\nDisallow: /\n'],
      ['404.html', '<html><meta name="robots" content="index,follow"></html>'],
      ['programme/index.html', '<html><meta name="robots" content="index,follow"></html>'],
      ['status/index.html', '<html><meta name="robots" content="index,follow"></html>'],
    ]) {
      const original = await readFile(join(source, file));
      await writeFile(join(source, file), invalid);
      await assert.rejects(prepareVercelOutput({ source, destination, config, sha }));
      await writeFile(join(source, file), original);
    }
  }));

test('indexing defaults closed and rejects unknown target spellings', () => {
  assert.equal(productionIndexing(undefined), false);
  assert.equal(productionIndexing(''), false);
  for (const target of ['Production', 'development', 'true'])
    assert.throws(() => productionIndexing(target), /Unknown WEB_DEPLOY_TARGET/);
});
