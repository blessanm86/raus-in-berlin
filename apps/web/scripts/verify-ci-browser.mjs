import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
assert.equal(require('playwright/package.json').version, '1.63.0');
assert.equal(process.env.PLAYWRIGHT_BROWSERS_PATH, '/ms-playwright');
const playwrightRequire = createRequire(require.resolve('playwright/package.json'));
const root = dirname(playwrightRequire.resolve('playwright-core/package.json'));
const { browsers } = JSON.parse(await readFile(join(root, 'browsers.json'), 'utf8'));
for (const name of ['chromium', 'chromium-headless-shell']) {
  const installed = browsers.find((browser) => browser.name === name);
  assert.equal(installed?.revision, '1243', `${name}: pinned browser revision`);
  assert.equal(installed?.browserVersion, '153.0.8010.12', `${name}: pinned browser version`);
}
const executable = chromium.executablePath();
assert(executable.startsWith('/ms-playwright/chromium-1243/'), executable);
const browser = await chromium.launch({ headless: true, timeout: 15000 });
try {
  assert.equal(browser.version(), '153.0.8010.12');
  console.log(
    JSON.stringify({
      playwright: '1.63.0',
      browser: browser.version(),
      executable,
      browsersPath: process.env.PLAYWRIGHT_BROWSERS_PATH,
    }),
  );
} finally {
  await browser.close();
}
