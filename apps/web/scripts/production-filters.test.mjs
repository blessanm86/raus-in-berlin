import { test } from 'node:test';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { gzipSync } from 'node:zlib';
import { chromium } from 'playwright';
import {
  eventDay,
  programmeBatchEnd,
  PROGRAMME_BATCH_SIZE,
  serializeProgrammeData,
} from '../src/lib/programme-batches.ts';
import { filterRow } from '../src/lib/programme-delivery.ts';
import { exampleProgramme } from '../src/data/example-programme.ts';
import { snapshotToCatalogue } from '../src/lib/public-events.ts';
import { usabilityEvents } from '../src/lib/usability-fixture.ts';
import { filterUrl, emptyFilters } from '../src/lib/filter-state.ts';
const dist = resolve(new URL('../dist/', import.meta.url).pathname);
const html = await readFile(resolve(dist, 'index.html'), 'utf8');
const { indexPath } = JSON.parse(
  html.match(/<script[^>]*data-programme-data[^>]*>([\s\S]*?)<\/script>/)[1],
);
const renderedAt = html.match(/data-rendered-at="([^"]+)"/)[1];
const inventory = snapshotToCatalogue(exampleProgramme(renderedAt), renderedAt).events;
const initialCount = programmeBatchEnd(inventory, PROGRAMME_BATCH_SIZE, eventDay);
const day = html.match(/data-reference-date="([^"]+)"/)[1];
const mime = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
};
async function fixture({ document = html, chunks = new Map() } = {}) {
  const server = createServer(async (req, res) => {
    try {
      const pathname = new URL(req.url, 'http://test').pathname;
      const file = resolve(
        dist,
        '.' + decodeURIComponent(pathname.endsWith('/') ? pathname + 'index.html' : pathname),
      );
      if (!file.startsWith(dist + '/')) throw Error('path');
      const bytes =
        pathname === '/'
          ? typeof document === 'function'
            ? document()
            : document
          : (chunks.get(pathname) ?? (await readFile(file)));
      res.writeHead(200, { 'Content-Type': mime[extname(file)] || 'application/octet-stream' });
      res.end(bytes);
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({
    headless: true,
    ignoreDefaultArgs: ['--hide-scrollbars'],
  });
  return {
    origin,
    browser,
    close: async () => {
      await browser.close();
      await new Promise((r) => server.close(r));
    },
  };
}
const count = (page) => page.locator('.fp-live-controls .fp-result [role="status"]');
const visible = (page) => page.locator('[data-event-id]:visible');
const settled = (page) =>
  page
    .locator('.wg-load-more [role="status"]')
    .getByText('Loading events…')
    .waitFor({ state: 'hidden' });
async function ready(page, url) {
  await page.goto(url);
  await page.locator('[data-filters-ready="true"]').waitFor();
  await settled(page);
}
async function apply(page) {
  await page.getByRole('button', { name: /^Show \d+ events$/ }).click();
  await settled(page);
}

test(
  'a missing search index leaves the first batch usable and reload restores filters',
  { timeout: 60000 },
  async () => {
    const f = await fixture();
    const page = await f.browser.newPage({
      viewport: { width: 1100, height: 760 },
      deviceScaleFactor: 2,
    });
    const indexUrl = f.origin + indexPath;
    let release;
    const response = new Promise((resolve) => {
      release = resolve;
    });
    const missing = async (route) => {
      await response;
      await route.fulfill({ status: 404 });
    };
    try {
      await page.route(indexUrl, missing);
      const requested = page.waitForRequest(indexUrl);
      await page.goto(f.origin + '/?q=Example+Hall');
      await requested;
      const initial = page.locator('[data-progressive-initial]');
      assert.equal(await initial.locator('[data-event-id]:visible').count(), 0);
      await page.locator('.wg-skeleton .wg-day').waitFor();
      const search = page.getByLabel('Search events or venues');
      assert.equal(
        await search.evaluate((input) => {
          input.focus();
          return input === document.activeElement;
        }),
        false,
        'Pending search must not take focus',
      );
      release();
      await page.getByText('Couldn’t load filters.', { exact: true }).waitFor();
      assert.equal(await initial.locator('[data-event-id]:visible').count(), initialCount);
      assert.equal(
        await page.getByRole('link', { name: 'Browse the full programme' }).getAttribute('href'),
        '/programme/',
      );
      if (process.env.FILTER_CAPTURE_DIR)
        await page.screenshot({
          path: `${process.env.FILTER_CAPTURE_DIR}/ble462-index-missing.png`,
        });
      await page.unroute(indexUrl, missing);
      await page.getByRole('button', { name: 'Reload programme' }).click();
      await page.locator('[data-filters-ready="true"]').waitFor();
      assert.equal(await search.inputValue(), 'Example Hall');
      await page.locator('[data-progressive-root] [data-event-id]').first().waitFor();
      assert.equal(await initial.count(), 0);
    } finally {
      release();
      await f.close();
    }
  },
);

// An inline link can wrap into several hit-testable fragments. Its union box
// includes empty space; visibility requires an exposed point on a real fragment.
function hiddenFocusedEvent() {
  const link = document.activeElement;
  if (!link?.matches('.wg-event h3 a')) return null;
  const exposed = [...link.getClientRects()].some((rect) => {
    const left = Math.max(0, rect.left),
      right = Math.min(innerWidth, rect.right);
    const top = Math.max(0, rect.top),
      bottom = Math.min(innerHeight, rect.bottom);
    if (right <= left || bottom <= top) return false;
    const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
    return link === hit || link.contains(hit);
  });
  return exposed ? null : link.textContent;
}

test(
  'built production controls: shared URLs, reload, browser history, search, invalid recovery and no layout shift',
  { timeout: 120000 },
  async () => {
    const f = await fixture();
    const page = await f.browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errors = [];
    const scripts = new Set();
    const diagnostics = [];
    page.on('console', (message) => {
      if (message.text().startsWith('[Raus in Berlin] Collection diagnostics'))
        diagnostics.push(message);
    });
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('response', (r) => {
      if (new URL(r.url()).pathname.endsWith('.js')) scripts.add(new URL(r.url()).pathname);
    });
    try {
      await page.clock.install({ time: new Date(`${day}T12:00:00Z`) });
      await ready(page, f.origin);
      assert.equal(diagnostics.length, 1);
      const metadata = await diagnostics[0].args()[1].jsonValue();
      assert.equal(metadata.generatedAt, html.match(/data-generated-at="([^"]+)"/)[1]);
      assert(Array.isArray(metadata.coverage));
      assert(metadata.total > 0);
      assert.equal(await page.locator('.wg-coverage').count(), 0);
      assert.equal(await page.getByText('Listings saved', { exact: false }).count(), 0);
      const total = inventory.length;
      assert.equal(await visible(page).count(), initialCount);
      assert(total > 0);
      assert.equal(await count(page).textContent(), `${total} events`);
      assert.equal(await page.locator('[data-filters]').count(), 0);
      assert.equal(await page.locator('astro-island [data-event-id]').count(), 0);
      await page.getByRole('button', { name: 'Venues', exact: true }).click();
      await page.getByRole('checkbox', { name: 'Example Gallery', exact: true }).click();
      await page.getByRole('checkbox', { name: 'Example Hall', exact: true }).click();
      await apply(page);
      await page.waitForURL((url) => url.searchParams.get('filter')?.includes('venueId=in='));
      const venueUrl = page.url();
      const venueCount = await visible(page).count();
      assert(venueCount > 0 && venueCount < total);
      await ready(page, venueUrl);
      assert.equal(await visible(page).count(), venueCount);
      await page.getByRole('button', { name: /^Venues/ }).click();
      assert(
        await page.getByRole('checkbox', { name: 'Example Gallery', exact: true }).isChecked(),
      );
      assert(await page.getByRole('checkbox', { name: 'Example Hall', exact: true }).isChecked());
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'Genre', exact: true }).click();
      await page.getByRole('checkbox', { name: 'Rock', exact: true }).click();
      assert.equal(page.url(), venueUrl);
      await page.keyboard.press('Escape');
      assert.equal(page.url(), venueUrl);
      await page.getByRole('button', { name: 'Genre', exact: true }).click();
      assert(!(await page.getByRole('checkbox', { name: 'Rock', exact: true }).isChecked()));
      await page.getByRole('checkbox', { name: 'Rock', exact: true }).click();
      await apply(page);
      assert(new URL(page.url()).searchParams.get('filter').includes('musicGenre'));
      await page.goBack();
      await page.getByRole('button', { name: /^Venues/ }).waitFor();
      await page.getByRole('button', { name: 'Remove Rock filter' }).waitFor({ state: 'detached' });
      await settled(page);
      assert.equal(await visible(page).count(), venueCount);
      await page.goForward();
      await page.getByRole('button', { name: 'Remove Rock filter' }).waitFor();
      await page.getByRole('button', { name: 'Clear all', exact: true }).click();
      assert.equal(new URL(page.url()).search, '');
      const beforeHistory = await page.evaluate(() => history.length);
      await page
        .getByRole('searchbox', { name: 'Search events or venues' })
        .pressSequentially('no-event-with-this-title');
      assert.equal(await page.evaluate(() => history.length), beforeHistory + 1);
      assert.equal(await count(page).textContent(), '0 events');
      await page.goBack();
      await page.getByRole('searchbox', { name: 'Search events or venues' }).waitFor();
      await page.waitForFunction(
        () => document.querySelector('input[aria-label="Search events or venues"]').value === '',
      );
      assert.equal(await visible(page).count(), initialCount);
      const fixed = filterUrl(f.origin, {
        ...emptyFilters(),
        range: { from: '2031-01-01', to: '2031-01-02' },
      });
      await ready(page, f.origin + fixed);
      assert.equal(await count(page).textContent(), '0 events');
      const dateTag = page.getByRole('button', { name: /^Clear date filter: .*2031/ });
      assert.match(await dateTag.textContent(), /2031/);
      await page.reload();
      await dateTag.waitFor();
      assert.match(await dateTag.textContent(), /2031/);
      assert.equal(await count(page).textContent(), '0 events');
      await ready(page, f.origin + '/?filter=eventType%3D%3Dunsupported');
      await page.getByRole('alert').waitFor();
      assert.equal(await count(page).textContent(), '0 events');
      assert.equal(await visible(page).count(), 0);
      await page.getByRole('button', { name: 'Clear all', exact: true }).click();
      assert.equal(await visible(page).count(), initialCount);
      await page.addStyleTag({ content: 'html{overflow-y:scroll}::-webkit-scrollbar{width:16px}' });
      await page.evaluate(() => scrollTo(0, 120));
      assert((await page.evaluate(() => innerWidth - document.documentElement.clientWidth)) > 0);
      const before = await page.locator('.wg-shell').boundingBox();
      await page.getByRole('button', { name: 'Choose dates' }).click();
      const after = await page.locator('.wg-shell').boundingBox();
      assert(Math.abs(before.x - after.x) < 0.5);
      assert(Math.abs(before.width - after.width) < 0.5);
      await page.keyboard.press('Escape');
      await ready(
        page,
        f.origin + '/?q=' + encodeURIComponent('<script>window.queryExecuted=true</script>'),
      );
      assert.equal(await count(page).textContent(), '0 events');
      assert.equal(await page.evaluate(() => window.queryExecuted), undefined);
      assert.deepEqual(errors, []);
      let bytes = 0;
      for (const path of scripts)
        bytes += gzipSync(await readFile(resolve(dist, '.' + path))).length;
      assert(bytes < 200 * 1024, `Controls JS budget exceeded: ${bytes}`);
      console.log(
        `Production browser JavaScript: ${scripts.size} requested files, ${bytes} bytes gzip total; events remain outside hydration.`,
      );
    } finally {
      await f.close();
    }
  },
);

test(
  'Berlin midnight/tab resume recomputes relative presets and removes yesterday without expiring today at start',
  { timeout: 60000 },
  async () => {
    const f = await fixture();
    const page = await f.browser.newPage();
    try {
      await page.clock.install({ time: new Date(`${day}T12:00:00Z`) });
      await ready(page, f.origin + '/?when=today');
      const today = await visible(page).count();
      assert(today > 0);
      const todayTag = page.getByRole('button', { name: 'Clear date filter: Today', exact: true });
      assert.equal((await todayTag.textContent()).trim(), 'Today');
      const next = new Date(`${day}T12:00:00Z`);
      next.setUTCDate(next.getUTCDate() + 1);
      await page.clock.setSystemTime(next);
      await page.evaluate(() => dispatchEvent(new Event('focus')));
      await page.waitForFunction(
        (expected) =>
          [...document.querySelectorAll('[data-event-id]:not([hidden])')].every(
            (el) => el.dataset.endDay >= expected,
          ),
        next.toISOString().slice(0, 10),
      );
      assert.equal(new URL(page.url()).searchParams.get('when'), 'today');
      assert(await todayTag.isVisible());
      await page.reload();
      await todayTag.waitFor();
      const dayRecords = await visible(page).evaluateAll((rows) =>
        rows.map((row) => ({ start: row.dataset.eventDay, end: row.dataset.endDay })),
      );
      assert(
        dayRecords.every(
          (row) =>
            row.start <= next.toISOString().slice(0, 10) &&
            row.end >= next.toISOString().slice(0, 10),
        ),
      );
      const generatedAt = Date.parse(html.match(/data-generated-at="([^"]+)"/)[1]);
      const staleBoundary = generatedAt + 8 * 24 * 60 * 60 * 1000;
      const warning = page.locator('[data-stale-warning]');
      await page.clock.setSystemTime(new Date(staleBoundary + 60_000));
      await page.evaluate(() => dispatchEvent(new Event('focus')));
      await warning.waitFor({ state: 'visible' });
      await page.clock.setSystemTime(new Date(staleBoundary - 60_000));
      await page.evaluate(() => dispatchEvent(new Event('focus')));
      await warning.waitFor({ state: 'hidden' });
    } finally {
      await f.close();
    }
  },
);

test(
  'production mobile/themes, keyboard dismissal and no-JavaScript content stay usable',
  { timeout: 120000 },
  async () => {
    const f = await fixture();
    try {
      for (const width of [1280, 390, 320])
        for (const scheme of ['dark', 'light']) {
          const page = await f.browser.newPage({
            viewport: { width, height: 900 },
            colorScheme: scheme,
          });
          await page.clock.install({ time: new Date(`${day}T12:00:00Z`) });
          await ready(page, f.origin);
          assert(!(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)));
          if (process.env.FILTER_CAPTURE_DIR)
            await page.screenshot({
              path: `${process.env.FILTER_CAPTURE_DIR}/${width}-${scheme}-default.png`,
            });
          for (const name of ['Choose dates', 'Event type', 'Genre', 'Venues']) {
            const trigger = page.getByRole('button', { name, exact: true });
            await trigger.click();
            const popup = page.getByRole('dialog');
            await popup.waitFor();
            const rect = await popup.boundingBox();
            assert(rect.x >= 0 && rect.x + rect.width <= width + 1);
            if (process.env.FILTER_CAPTURE_DIR)
              await page.screenshot({
                path: `${process.env.FILTER_CAPTURE_DIR}/${width}-${scheme}-${name.replaceAll(' ', '-')}.png`,
              });
            await page.keyboard.press('Escape');
            await trigger.waitFor();
            await page.waitForFunction(
              (el) => el === document.activeElement,
              await trigger.elementHandle(),
            );
          }
          await page.close();
        }
      const page = await f.browser.newPage({ javaScriptEnabled: false });
      await page.goto(f.origin + '/?when=today');
      assert.equal(await page.locator('astro-island [data-event-id]').count(), 0);
      assert((await page.locator('[data-event-id]').count()) > 0);
      assert((await page.locator('.wg-event h3 a').count()) > 0);
      assert.equal(await page.getByRole('button', { name: 'Choose dates' }).count(), 0);
      assert(await page.locator('.wg-nojs').isVisible());
    } finally {
      await f.close();
    }
  },
);

test('venue search stays available at the end of the list and the footer stays put', async () => {
  const f = await fixture();
  try {
    for (const height of [480, 844]) {
      const page = await f.browser.newPage({ viewport: { width: 390, height } });
      await ready(page, f.origin);
      await page.getByRole('button', { name: 'Venues', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Venues' });
      const search = dialog.getByRole('searchbox', { name: 'Find a venue' });
      const footer = dialog.getByRole('button', { name: /^Show \d+ events$/ });
      const choices = dialog.getByRole('checkbox');
      const searchBefore = await search.boundingBox();
      const footerBefore = await footer.boundingBox();

      const last = choices.last();
      const lastBefore = await last.boundingBox();
      await last.evaluate((el) => el.scrollIntoView({ block: 'end' }));
      assert((await last.boundingBox()).y < lastBefore.y, 'Fixture must overflow');
      assert.deepEqual(await search.boundingBox(), searchBefore, 'Search moved on list scroll');
      assert.deepEqual(await footer.boundingBox(), footerBefore, 'Footer moved on list scroll');

      await dialog.getByRole('button', { name: 'Cancel venues changes' }).focus();
      await page.keyboard.press('Tab');
      assert(await search.evaluate((el) => el === document.activeElement));
      for (const choice of await choices.all()) {
        await page.keyboard.press('Tab');
        assert(await choice.evaluate((el) => el === document.activeElement));
        const box = await choice.boundingBox();
        assert(
          box.y >= searchBefore.y + searchBefore.height && box.y + box.height <= footerBefore.y,
        );
      }
      await page.keyboard.press('Tab');
      assert(await footer.evaluate((el) => el === document.activeElement));

      await search.fill('Example Yard');
      assert.equal(await choices.count(), 1);
      assert.equal(await dialog.getByRole('checkbox', { name: 'Example Yard' }).count(), 1);
      assert.deepEqual(await footer.boundingBox(), footerBefore, 'Footer moved with one match');
      await search.press('End');
      await search.pressSequentially(' no such venue');
      assert.equal(await choices.count(), 0);
      assert(await dialog.getByText('No venues match that name.').isVisible());
      assert.deepEqual(await footer.boundingBox(), footerBefore, 'Footer moved with no matches');
      await page.close();
    }
  } finally {
    await f.close();
  }
});

test(
  'initial HTML reserves the actual controls and summary layout before hydration',
  { timeout: 60000 },
  async () => {
    const f = await fixture();
    const page = await f.browser.newPage({ viewport: { width: 390, height: 900 } });
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    try {
      await page.clock.install({ time: new Date(`${day}T12:00:00Z`) });
      await page.route('**/*.js', async (route) => {
        await gate;
        await route.continue();
      });
      await page.goto(f.origin, { waitUntil: 'commit' });
      await page.locator('[data-static-summary]').waitFor({ state: 'attached' });
      await page.evaluate(() => document.fonts.ready);
      const before = await page.locator('.wg-days').boundingBox();
      assert(await page.getByRole('button', { name: 'Choose dates' }).isVisible());
      release();
      await page.locator('[data-filters-ready="true"]').waitFor();
      await page.waitForFunction(() => document.querySelector('[data-static-summary]').hidden);
      const after = await page.locator('.wg-days').boundingBox();
      assert(
        Math.abs(before.y - after.y) < 0.5,
        `Hydration moved events by ${after.y - before.y}px`,
      );
    } finally {
      release();
      await f.close();
    }
  },
);

test(
  'scrolling appends real date-complete batches and the meter uses revealed results',
  { timeout: 60000 },
  async () => {
    const f = await fixture();
    const page = await f.browser.newPage({ viewport: { width: 390, height: 900 } });
    try {
      await page.clock.install({ time: new Date(`${day}T12:00:00Z`) });
      await ready(page, f.origin);
      const first = await page.locator('[data-progressive-root] [data-event-id]').count();
      assert.equal(first, initialCount);
      assert(first < inventory.length);
      assert.equal(await count(page).textContent(), `${inventory.length} events`);
      await page.locator('.wg-load-more').scrollIntoViewIfNeeded();
      await page.waitForFunction(
        (before) =>
          Number(document.querySelector('[data-revealed-count]').dataset.revealedCount) > before,
        first,
      );
      const shown = await page.locator('[data-progressive-root] [data-event-id]').count();
      assert(shown > first && shown < inventory.length);
      assert.equal(
        Number(
          await page.getByRole('progressbar', { name: 'Events revealed' }).getAttribute('value'),
        ),
        shown,
      );
      assert.equal(
        Number(
          await page.getByRole('progressbar', { name: 'Events revealed' }).getAttribute('max'),
        ),
        inventory.length,
      );
      const ids = await page
        .locator('[data-progressive-root] [data-event-id]')
        .evaluateAll((rows) => rows.map((row) => row.dataset.eventId));
      assert.equal(new Set(ids).size, ids.length);
      const progress = await page.locator('.wg-list-progress').boundingBox();
      assert(Math.abs(progress.y) < 1);
    } finally {
      await f.close();
    }
  },
);

test('mid-list phone filters dismiss in place and apply at the start of the new results', async () => {
  const f = await fixture();
  const page = await f.browser.newPage({
    viewport: { width: 390, height: 844 },
    reducedMotion: 'reduce',
  });
  try {
    await page.clock.install({ time: new Date(`${day}T12:00:00Z`) });
    await ready(page, f.origin);
    await page.evaluate(() => scrollTo(0, 1250));
    const trigger = page.getByRole('button', { name: /^Filters/ });
    const panel = page.getByRole('dialog', { name: 'Filters', exact: true });
    const before = await page.evaluate(() => scrollY);
    const originalUrl = page.url();
    const clickPinned = async () => {
      // A locator.click() scrolls the sticky button's normal-flow position into view first.
      await trigger.waitFor();
      const box = await trigger.boundingBox();
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    };
    assert.equal(before, 1250);
    await clickPinned();
    const geometry = await panel.boundingBox();
    const pinned = await page.locator('.fp-live-bar').boundingBox();
    assert.equal(
      geometry.y,
      pinned.y + pinned.height,
      'Panel must open immediately below the pinned bar',
    );
    assert.equal(await page.evaluate(() => scrollY), before);
    const search = panel.getByRole('searchbox', { name: 'Search events or venues' });
    const field = await search.evaluate((input) => {
      const { borderTopWidth, borderTopStyle } = getComputedStyle(input);
      return { height: input.getBoundingClientRect().height, borderTopWidth, borderTopStyle };
    });
    assert(field.height >= 44, `Search target is only ${field.height}px tall`);
    assert(parseFloat(field.borderTopWidth) > 0 && field.borderTopStyle === 'solid');
    await search.fill('Unapplied search');
    await page.mouse.move(200, 750);
    await page.mouse.wheel(0, 260);
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'hidden' });
    assert(await trigger.evaluate((el) => el === document.activeElement));
    assert.equal(await page.evaluate(() => scrollY), before);
    assert.equal(page.url(), originalUrl, 'Dismissal must not commit the draft');

    await clickPinned();
    assert.equal(await panel.getByRole('searchbox').inputValue(), '');
    const distant = inventory
      .slice(initialCount)
      .find((event) =>
        inventory.every((other) => other.id === event.id || !other.name.includes(event.name)),
      );
    assert(distant);
    await panel.getByRole('searchbox').fill(distant.name);
    await panel.getByRole('button', { name: 'Show 1 event', exact: true }).click();
    await panel.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => scrollY < 800);
    const row = page.locator(`[data-progressive-root] [data-event-id="${distant.id}"]`);
    await row.waitFor();
    assert.equal(await count(page).textContent(), '1 event');
    const first = await row.boundingBox();
    assert(
      first.y >= 56 && first.y + first.height <= 844,
      'Sticky content must not hide the first matching row',
    );
  } finally {
    await f.close();
  }
});

test(
  'Show more works without an observer, preserves keyboard focus and filters the complete inventory',
  { timeout: 120000 },
  async () => {
    const f = await fixture();
    const page = await f.browser.newPage({ viewport: { width: 1280, height: 900 } });
    try {
      await page.addInitScript(() => {
        window.IntersectionObserver = undefined;
      });
      await page.clock.install({ time: new Date(`${day}T12:00:00Z`) });
      await ready(page, f.origin);
      await page.getByRole('button', { name: 'Show more events', exact: true }).click();
      const next = programmeBatchEnd(inventory, initialCount + PROGRAMME_BATCH_SIZE, eventDay);
      await page.waitForFunction(
        (expected) =>
          document.querySelectorAll('[data-progressive-root] [data-event-id]').length === expected,
        next,
      );
      assert(await page.evaluate(() => document.activeElement.matches('[data-date-heading]')));
      let iterations = 0;
      while (await page.getByRole('button', { name: 'Show more events', exact: true }).count()) {
        assert(++iterations < 100);
        await page.getByRole('button', { name: 'Show more events', exact: true }).click();
        await settled(page);
      }
      assert.equal(
        await page.locator('[data-progressive-root] [data-event-id]').count(),
        inventory.length,
      );
      assert.equal(
        Number(
          await page.getByRole('progressbar', { name: 'Events revealed' }).getAttribute('value'),
        ),
        inventory.length,
      );
      assert(await page.evaluate(() => document.activeElement.matches('[data-date-heading]')));
      const distant = inventory
        .slice(initialCount)
        .find((event) =>
          inventory.every((other) => other.id === event.id || !other.name.includes(event.name)),
        );
      assert(distant);
      await page.getByRole('searchbox', { name: 'Search events or venues' }).fill(distant.name);
      await page.waitForFunction(
        (id) =>
          [...document.querySelectorAll('[data-progressive-root] [data-event-id]')].some(
            (row) => row.dataset.eventId === id,
          ),
        String(distant.id),
      );
      assert.equal(await page.locator('[data-progressive-root] [data-event-id]').count(), 1);
      assert.equal(await count(page).textContent(), '1 event');
      assert.equal(await page.getByRole('progressbar').count(), 0);
      await page.getByRole('button', { name: 'Clear all', exact: true }).click();
      assert.equal(
        await page.locator('[data-progressive-root] [data-event-id]').count(),
        initialCount,
      );
      assert.equal(Number(await page.getByRole('progressbar').getAttribute('value')), initialCount);
    } finally {
      await f.close();
    }
  },
);

test(
  'a shared later match fetches only its chunk, announces failure and ignores stale responses',
  { timeout: 60000 },
  async () => {
    const f = await fixture();
    const page = await f.browser.newPage({
      viewport: { width: 390, height: 900 },
      deviceScaleFactor: 2,
      colorScheme: 'dark',
    });
    const distant = inventory
      .slice(initialCount + PROGRAMME_BATCH_SIZE)
      .find((event) =>
        inventory.every(
          (other) =>
            other.id === event.id || !other.name.toLowerCase().includes(event.name.toLowerCase()),
        ),
      );
    assert(distant);
    const filter = f.origin + '/?q=' + encodeURIComponent(distant.name);
    const requests = [];
    let releaseFirst, releaseRetry;
    const first = new Promise((resolve) => {
      releaseFirst = resolve;
    });
    const retry = new Promise((resolve) => {
      releaseRetry = resolve;
    });
    const status = page.locator('.wg-load-more [role="status"]');
    const capture = async (state) => {
      if (process.env.FILTER_CAPTURE_DIR)
        await page.screenshot({ path: `${process.env.FILTER_CAPTURE_DIR}/ble352-${state}.png` });
    };
    try {
      await page.addInitScript(() => {
        window.IntersectionObserver = undefined;
      });
      await page.route(
        (url) => /^\/programme\/.*\.json$/.test(url.pathname) && url.pathname !== indexPath,
        async (route) => {
          requests.push(new URL(route.request().url()).pathname);
          if (requests.length === 1) {
            await first;
            await route.fulfill({ status: 503 });
          } else {
            await retry;
            await route.continue();
          }
        },
      );
      await ready(page, f.origin);
      assert.equal(await visible(page).count(), initialCount);
      assert.deepEqual(requests, []);
      await page.goto(filter);
      await status.getByText('Loading events…').waitFor();
      assert.equal(await count(page).textContent(), '1 event');
      assert.equal(await visible(page).count(), 0);
      await page.locator('.wg-skeleton .wg-day').waitFor();
      const require = createRequire(import.meta.url);
      const addon = createRequire(require.resolve('@storybook/addon-a11y/package.json'));
      await page.addScriptTag({ path: addon.resolve('axe-core/axe.min.js') });
      const axeCheck = () =>
        page.evaluate(async () =>
          (
            await axe.run(document, {
              runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] },
            })
          ).violations.map((v) => v.id),
        );
      assert.deepEqual(await axeCheck(), []);
      await capture('loading');
      releaseFirst();
      const button = page.getByRole('button', { name: 'Retry loading events' });
      await button.waitFor();
      assert.equal(await status.textContent(), 'Couldn’t load the events.');
      assert.equal(
        await page.getByRole('link', { name: 'Browse the full programme' }).getAttribute('href'),
        '/programme/',
      );
      assert.deepEqual(await axeCheck(), []);
      await capture('retry');
      await button.focus();
      await page.keyboard.press('Enter');
      await status.getByText('Loading events…').waitFor();
      const search = page.getByRole('searchbox', { name: 'Search events or venues' });
      await search.fill('no-event-with-this-title');
      await page.getByRole('heading', { name: 'Nothing on this list.' }).waitFor();
      const response = page.waitForResponse(
        (r) => new URL(r.url()).pathname === requests[0] && r.ok(),
      );
      releaseRetry();
      await (await response).finished();
      assert.equal(await visible(page).count(), 0);
      assert.equal(await count(page).textContent(), '0 events');
      await search.fill(distant.name);
      await visible(page).first().waitFor();
      assert.deepEqual(
        await visible(page).evaluateAll((rows) => rows.map((row) => row.dataset.eventId)),
        [String(distant.id)],
      );
      assert.match(requests[0], /^\/programme\/[a-f0-9]{16}\.json$/);
      assert.deepEqual(
        requests,
        [requests[0], requests[0]],
        'Only the matching chunk may be fetched, with one retry',
      );
      await capture('later-match');
    } finally {
      releaseFirst();
      releaseRetry();
      await f.close();
    }
  },
);

test(
  'a missing chunk offers a page reload that keeps the applied search',
  { timeout: 60000 },
  async () => {
    const distant = inventory
      .slice(initialCount + PROGRAMME_BATCH_SIZE)
      .find((event) =>
        inventory.every(
          (other) =>
            other.id === event.id || !other.name.toLowerCase().includes(event.name.toLowerCase()),
        ),
      );
    assert(distant);
    const removed = '/programme/0000000000000000.json';
    const stalePath = '/programme/stale-index.json';
    const index = await readFile(resolve(dist, '.' + indexPath), 'utf8');
    const staleIndex = index.replace(/\/programme\/[a-f0-9]{16}\.json/g, removed);
    assert.notEqual(staleIndex, index);
    let documents = 0;
    const f = await fixture({
      document: () => (documents++ === 0 ? html.replace(indexPath, stalePath) : html),
      chunks: new Map([[stalePath, staleIndex]]),
    });
    const url = f.origin + '/?q=' + encodeURIComponent(distant.name);
    try {
      for (const input of ['pointer', 'keyboard']) {
        documents = 0;
        const page = await f.browser.newPage({
          viewport: { width: 390, height: 900 },
          deviceScaleFactor: 2,
          colorScheme: 'dark',
        });
        const removedRequests = [];
        page.on('request', (request) => {
          if (new URL(request.url()).pathname === removed) removedRequests.push(request.url());
        });
        const missing = page.waitForResponse(
          (response) => new URL(response.url()).pathname === removed,
        );
        await ready(page, url);
        assert.equal((await missing).status(), 404);
        const status = page.locator('.wg-load-more [role="status"]');
        assert.equal(
          await status.textContent(),
          'The programme was updated.',
          'A real chunk 404 must offer recovery from the old index',
        );
        assert.equal(await count(page).textContent(), '1 event');
        assert.equal(await page.getByRole('button', { name: 'Retry loading events' }).count(), 0);
        const fallback = page.getByRole('link', { name: 'Browse the full programme' });
        assert.equal(await fallback.getAttribute('href'), '/programme/');
        const reload = page.getByRole('button', { name: 'Reload programme' });
        if (input === 'keyboard') {
          await fallback.focus();
          await page.keyboard.press('Shift+Tab');
          assert(
            await reload.evaluate(
              (button) => button === document.activeElement && button.matches(':focus-visible'),
            ),
          );
          if (process.env.FILTER_CAPTURE_DIR)
            await page.screenshot({ path: `${process.env.FILTER_CAPTURE_DIR}/ble363-updated.png` });
          await page.keyboard.press('Enter');
        } else {
          await reload.click();
        }
        await page.locator(`[data-event-id="${distant.id}"]:visible`).waitFor();
        assert.equal(page.url(), url);
        assert.equal(
          await page.evaluate(() => performance.getEntriesByType('navigation')[0].type),
          'reload',
        );
        assert.deepEqual(
          await visible(page).evaluateAll((rows) => rows.map((row) => row.dataset.eventId)),
          [String(distant.id)],
        );
        assert.equal(documents, 2);
        assert.equal(removedRequests.length, 1);
        await page.close();
      }
    } finally {
      await f.close();
    }
  },
);

test(
  'no-JavaScript homepage links to every listing with unique IDs',
  { timeout: 60000 },
  async () => {
    const f = await fixture();
    const page = await f.browser.newPage({
      javaScriptEnabled: false,
      viewport: { width: 390, height: 900 },
      deviceScaleFactor: 2,
    });
    try {
      await page.goto(f.origin);
      assert.equal(await visible(page).count(), initialCount);
      assert.equal(await page.getByRole('button', { name: 'Show more events' }).count(), 0);
      assert.equal(await page.getByRole('progressbar').count(), 0);
      if (process.env.FILTER_CAPTURE_DIR)
        await page.screenshot({ path: `${process.env.FILTER_CAPTURE_DIR}/ble352-nojs-home.png` });
      await page.getByRole('link', { name: 'Browse the full programme' }).click();
      assert.equal(new URL(page.url()).pathname, '/programme/');
      // The URL can change before Chromium finishes parsing the full programme.
      await page.waitForLoadState('domcontentloaded');
      assert.deepEqual(
        await visible(page).evaluateAll((rows) => rows.map((row) => row.dataset.eventId)),
        inventory.map((event) => String(event.id)),
      );
      assert.equal(
        await page.locator('[data-nojs-programme] .wg-event h3 a').count(),
        inventory.filter((event) => event.sourceLinks?.length).length,
      );
      const ids = await page.locator('[id]').evaluateAll((nodes) => nodes.map((node) => node.id));
      assert.equal(new Set(ids).size, ids.length);
      assert.equal(await page.locator('astro-island').count(), 0);
      if (process.env.FILTER_CAPTURE_DIR)
        await page.screenshot({ path: `${process.env.FILTER_CAPTURE_DIR}/ble352-nojs-full.png` });
      await page.setViewportSize({ width: 320, height: 256 });
      await page.locator('.wg-event h3 a').nth(8).focus();
      for (let step = 0; step < 8; step++) {
        await page.keyboard.press('Shift+Tab');
        assert.equal(
          await page.evaluate(hiddenFocusedEvent),
          null,
          'Short no-JS viewport obscured a focused event link',
        );
      }
      await page.getByRole('link', { name: 'Back to filters' }).click();
      assert.equal(new URL(page.url()).pathname, '/');
    } finally {
      await f.close();
    }
  },
);

test(
  'fresh island prop identities never restore duplicate or unfiltered static rows',
  { timeout: 60000 },
  async () => {
    const f = await fixture();
    const page = await f.browser.newPage();
    const errors = [];
    const diagnostics = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (message) => {
      if (message.text().startsWith('[Raus in Berlin] Collection diagnostics'))
        diagnostics.push(message);
    });
    try {
      await page.clock.install({ time: new Date(`${day}T12:00:00Z`) });
      await ready(page, f.origin);
      await page.getByRole('button', { name: 'Genre', exact: true }).click();
      await page.getByRole('checkbox', { name: 'Rock', exact: true }).click();
      await apply(page);
      const filtered = await count(page).textContent();
      for (let pass = 0; pass < 2; pass++) {
        const before = diagnostics.length;
        const initialized = page.waitForEvent('console', {
          predicate: (message) =>
            message.text().startsWith('[Raus in Berlin] Collection diagnostics'),
        });
        await page.locator('astro-island').evaluate((island) => {
          island.setAttribute('ssr', '');
          island.setAttribute('props', island.getAttribute('props'));
        });
        await initialized;
        await page.evaluate(
          () =>
            new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        );
        assert(diagnostics.length > before, 'Expected a fresh initialization');
        assert.equal(await count(page).textContent(), filtered);
        const ids = await page.locator('[id]').evaluateAll((nodes) => nodes.map((node) => node.id));
        assert.equal(new Set(ids).size, ids.length);
        assert.equal(await page.locator('[data-progressive-initial]').count(), 0);
      }
      assert.deepEqual(errors, []);
    } finally {
      await f.close();
    }
  },
);

// Replace only the public presentation payloads; production assets and controls stay intact.
function withEvents(events) {
  const data = { initial: [], indexPath };
  const index = [];
  const chunks = new Map();
  for (let offset = 0; offset < events.length;) {
    const end = programmeBatchEnd(events, offset + PROGRAMME_BATCH_SIZE, eventDay);
    const batch = events.slice(offset, end);
    const path = offset ? `/programme/test-${offset}.json` : null;
    if (path) chunks.set(path, JSON.stringify(batch));
    else data.initial = batch;
    index.push([path, batch.map(filterRow)]);
    offset = end;
  }
  chunks.set(indexPath, JSON.stringify(index));
  return {
    chunks,
    document: html.replace(
      /(<script[^>]*data-programme-data[^>]*>)[\s\S]*?(<\/script>)/,
      (_, start, end) => start + serializeProgrammeData(data) + end,
    ),
  };
}
test(
  'dense production days retain date context and long/uncertain/status rows at every layout',
  { timeout: 120000 },
  async () => {
    const events = usabilityEvents(day);
    const f = await fixture(withEvents(events));
    const errors = [];
    try {
      for (const width of [320, 390, 768, 1280])
        for (const colorScheme of ['dark', 'light']) {
          const page = await f.browser.newPage({ viewport: { width, height: 900 }, colorScheme });
          page.on('pageerror', (e) => errors.push(e.message));
          await page.addInitScript(() => {
            window.IntersectionObserver = undefined;
          });
          await page.clock.install({ time: new Date(`${day}T12:00:00Z`) });
          await ready(page, f.origin);
          assert.equal(await count(page).textContent(), '128 events');
          assert.equal(await page.locator('[data-progressive-root] [data-event-id]').count(), 75);
          assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
          const root = page.locator('[data-progressive-root]');
          assert.equal(
            await root.locator('[data-event-id="synthetic-usability-0-1"] .wg-event-genre').count(),
            0,
          );
          assert.equal(
            await root.locator('[data-event-id="synthetic-usability-0-1"] time').count(),
            0,
          );
          for (const label of [
            'N/A',
            'Cancelled',
            'Postponed',
            'Rescheduled',
            'Sold out',
            '02:30 · DST ambiguous',
          ])
            assert(await root.getByText(label, { exact: true }).isVisible());
          await root.locator('[data-event-id="synthetic-usability-0-35"]').scrollIntoViewIfNeeded();
          const progress = await page.locator('.wg-list-progress').boundingBox();
          const date = await root.locator('.wg-calendar').boundingBox();
          assert(Math.abs(progress.y) < 1);
          assert(date.y >= progress.y + progress.height - 1);
          assert(date.y <= progress.y + progress.height + 17);
          await page.getByRole('button', { name: 'Show more events', exact: true }).click();
          await settled(page);
          assert.equal(await root.locator('[data-event-id]').count(), 128);
          const ids = await page.locator('[id]').evaluateAll((els) => els.map((el) => el.id));
          assert.equal(new Set(ids).size, ids.length);
          await page.close();
        }
      assert.deepEqual(errors, []);
    } finally {
      await f.close();
    }
  },
);
test(
  'genuine empty and expired saved programmes never refer to removed coverage UI',
  { timeout: 60000 },
  async () => {
    for (const expired of [false, true]) {
      const f = await fixture(withEvents(expired ? inventory : []));
      const page = await f.browser.newPage();
      try {
        await page.clock.install({
          time: new Date(expired ? '2050-01-01T12:00:00Z' : `${day}T12:00:00Z`),
        });
        await ready(page, f.origin);
        assert.equal(await count(page).textContent(), '0 events');
        assert(
          await page
            .getByRole('heading', { name: 'No upcoming events in this saved list.' })
            .isVisible(),
        );
        assert.equal(await page.getByText(/coverage above/).count(), 0);
        assert(
          await page
            .getByText('Venues may have newer listings on their own websites.', { exact: true })
            .isVisible(),
        );
        assert.equal(await page.locator('[data-progressive-root] [data-event-id]').count(), 0);
        assert.equal(
          await page.getByRole('button', { name: 'Show all events', exact: true }).isVisible(),
          false,
        );
        if (expired) assert(await page.locator('[data-stale-warning]').isVisible());
      } finally {
        await f.close();
      }
    }
  },
);

test(
  'focus visibility distinguishes wrapped text gaps from genuinely obscured links',
  { timeout: 30000 },
  async () => {
    const f = await fixture();
    const page = await f.browser.newPage({ viewport: { width: 320, height: 900 } });
    try {
      await page.setContent(
        `<style>body{margin:0}main{margin:240px 20px;width:180px}h3{margin:0;font:48px/1.2 Arial}a{color:black}#plain{font-size:24px}</style><main class="wg-event"><h3><a id="wrapped" href="#">Wide<br>I<br>Wide</a></h3><h3><a id="plain" href="#">Short</a></h3></main>`,
      );
      await page.locator('#wrapped').focus();
      assert.equal(
        await page.locator('#wrapped').evaluate((a) => a.getClientRects().length > 1),
        true,
      );
      // Qualify the observed counterexample independently: the old union-box sample
      // hits the heading, even though the focused text fragments are visible.
      assert.equal(
        await page.locator('#wrapped').evaluate((a) => {
          const r = a.getBoundingClientRect();
          return document.elementFromPoint(r.x + 20, r.y + r.height / 2) === a;
        }),
        false,
      );
      assert.equal(await page.evaluate(hiddenFocusedEvent), null, 'Wrapped visible link must pass');
      await page.locator('#plain').focus();
      assert.equal(
        await page.evaluate(hiddenFocusedEvent),
        null,
        'Unwrapped visible link must pass',
      );
      await page.evaluate(() => {
        const cover = document.createElement('div');
        cover.id = 'cover';
        cover.style.cssText = 'position:fixed;inset:0;background:white;z-index:9999';
        document.body.append(cover);
      });
      for (const [id, title] of [
        ['wrapped', 'WideIWide'],
        ['plain', 'Short'],
      ]) {
        await page.locator('#' + id).focus();
        assert.equal(
          await page.evaluate(hiddenFocusedEvent),
          title,
          'Fully covered focused link must fail',
        );
      }
      await page.locator('#cover').evaluate((el) => el.remove());
      await page.locator('#wrapped').focus();
      assert.equal(
        await page.evaluate(hiddenFocusedEvent),
        null,
        'Removing the obstruction must restore the passing control',
      );
    } finally {
      await f.close();
    }
  },
);

test(
  'reverse keyboard navigation keeps event focus visible below sticky content',
  { timeout: 120000 },
  async () => {
    const f = await fixture();
    try {
      for (const width of [320, 1280])
        for (const colorScheme of ['dark', 'light'])
          for (const enlarged of [false, true]) {
            const page = await f.browser.newPage({ viewport: { width, height: 900 }, colorScheme });
            await page.addInitScript(() => {
              window.IntersectionObserver = undefined;
            });
            await ready(page, f.origin);
            if (enlarged) await page.addStyleTag({ content: 'html{font-size:200%!important}' });
            await page.locator('[data-progressive-root] .wg-event h3 a').nth(30).focus();
            for (let i = 0; i < 31; i++) {
              await page.keyboard.press('Shift+Tab');
              const hidden = await page.evaluate(hiddenFocusedEvent);
              assert.equal(
                hidden,
                null,
                `Hidden focused event at ${width}px / ${colorScheme} / enlarged=${enlarged}: ${hidden}`,
              );
            }
            await page.close();
          }
    } finally {
      await f.close();
    }
  },
);
test(
  'long applied tags and classification guidance leave the results and trigger in place',
  { timeout: 60000 },
  async () => {
    const f = await fixture();
    try {
      for (const width of [320, 1280]) {
        const page = await f.browser.newPage({ viewport: { width, height: 900 } });
        await ready(page, f.origin);
        const resultsY = () =>
          page
            .locator('[data-progressive-shell]')
            .evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
        const before = await resultsY();
        const trigger = await page
          .getByRole('button', { name: 'Genre', exact: true })
          .boundingBox();
        await page.getByRole('button', { name: 'Genre', exact: true }).click();
        const choices = page.getByRole('dialog').getByRole('checkbox');
        for (let i = 0; i < 10; i++) await choices.nth(i).click();
        await apply(page);
        const selected = await page
          .getByRole('button', { name: 'Genre 10', exact: true })
          .boundingBox();
        assert.equal(selected.width, trigger.width);
        // Phones accept a list jump for applied tags instead of reserving empty rows.
        const reserved = width > 950;
        if (reserved) assert(Math.abs((await resultsY()) - before) < 0.5);
        const tags = page.getByRole('group', { name: 'Applied filters' }).getByRole('button');
        assert.equal(await tags.count(), 10);
        if (width === 320) {
          const clear = page.getByRole('button', { name: 'Clear all', exact: true });
          const position = await clear.boundingBox();
          await tags.last().focus();
          assert(
            await tags.last().evaluate((el) => {
              const r = el.getBoundingClientRect();
              return el.contains(
                document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2),
              );
            }),
          );
          assert.equal((await clear.boundingBox()).x, position.x);
        }
        await page.getByRole('button', { name: 'Some events hidden', exact: true }).click();
        const info = page.getByRole('dialog', { name: 'Some events hidden' });
        assert(
          await info.getByText('Some events aren’t labelled yet', { exact: false }).isVisible(),
        );
        if (reserved) assert(Math.abs((await resultsY()) - before) < 0.5);
        await page.close();
      }
    } finally {
      await f.close();
    }
  },
);

test(
  'resizing open filters to landscape preserves the draft and keeps Apply visible',
  { timeout: 60000 },
  async () => {
    const f = await fixture();
    const page = await f.browser.newPage({ viewport: { width: 390, height: 844 } });
    try {
      for (const name of ['Event type', 'Choose dates']) {
        await ready(page, f.origin);
        await page.getByRole('button', { name, exact: true }).click();
        const dates = name === 'Choose dates';
        const draft = dates
          ? page.getByRole('button', { name: 'Today', exact: true })
          : page.getByRole('checkbox').last();
        await draft.click();
        await page.setViewportSize({ width: 844, height: 390 });
        const applyButton = page.getByRole('button', {
          name: dates ? 'Apply dates' : /^Show \d+ events?$/,
        });
        // No focus, scrolling, or click before the hit test: those can reveal a clipped action.
        await page.waitForFunction(
          (selector) => {
            const button = document.querySelector(selector);
            if (!button) return false;
            const { left, top, bottom, width } = button.getBoundingClientRect();
            return [top + 1, bottom - 1].every((y) =>
              button.contains(document.elementFromPoint(left + width / 2, y)),
            );
          },
          dates ? '.cd-apply' : '.fp-popup .fp-apply',
          { timeout: 3000 },
        );
        if (dates) assert.equal(await draft.getAttribute('aria-pressed'), 'true');
        else assert(await draft.isChecked());
        await applyButton.click();
        await page.getByRole('dialog').waitFor({ state: 'hidden' });
        const params = new URL(page.url()).searchParams;
        if (dates) assert.equal(params.get('when'), 'today');
        else assert(params.has('filter'));
        await page.setViewportSize({ width: 390, height: 844 });
      }
    } finally {
      await f.close();
    }
  },
);

test(
  'short-height date and venue popups keep their complete content scrollable',
  { timeout: 60000 },
  async () => {
    const f = await fixture();
    try {
      for (const colorScheme of ['dark', 'light']) {
        const page = await f.browser.newPage({
          viewport: { width: 320, height: 256 },
          colorScheme,
        });
        await ready(page, f.origin);
        for (const name of ['Choose dates', 'Venues']) {
          await page.getByRole('button', { name, exact: true }).click();
          const geometry = await page.getByRole('dialog').evaluate((el) => {
            const body = el.querySelector('.cd-picker-body,.fp-popup-body');
            return {
              body: body.getBoundingClientRect().height,
              popupHeight: el.clientHeight,
              popupScroll: el.scrollHeight,
              overflow: getComputedStyle(el).overflowY,
            };
          });
          assert(geometry.body > 40, `${name} content collapsed: ${JSON.stringify(geometry)}`);
          if (name === 'Choose dates') {
            assert(geometry.popupScroll > geometry.popupHeight);
            assert(['auto', 'scroll'].includes(geometry.overflow));
            await page.getByRole('button', { name: 'Today', exact: true }).focus();
            await page.keyboard.press('Enter');
            await page.getByRole('button', { name: 'Apply dates', exact: true }).focus();
            await page.keyboard.press('Enter');
            assert(new URL(page.url()).searchParams.get('when') === 'today');
          } else {
            await page.getByRole('checkbox').last().focus();
            await page.keyboard.press('Space');
            await page.getByRole('button', { name: /^Show \d+ events$/ }).focus();
            await page.keyboard.press('Enter');
            assert(new URL(page.url()).searchParams.has('filter'));
          }
          await page.getByRole('dialog').waitFor({ state: 'hidden' });
        }
        await page.close();
      }
    } finally {
      await f.close();
    }
  },
);

test(
  'integrated page and popups retain WCAG axe rules under user display settings',
  { timeout: 180000 },
  async () => {
    const require = createRequire(import.meta.url);
    const addon = createRequire(require.resolve('@storybook/addon-a11y/package.json'));
    const source = await readFile(addon.resolve('axe-core/axe.min.js'), 'utf8');
    const f = await fixture();
    try {
      for (const mode of ['normal', 'text200', 'spacing', 'forced', 'reflow'])
        for (const colorScheme of ['dark', 'light']) {
          const page = await f.browser.newPage({
            viewport: {
              width: mode === 'normal' ? 1280 : 320,
              height: mode === 'reflow' ? 256 : 900,
            },
            colorScheme,
            forcedColors: mode === 'forced' ? 'active' : 'none',
            reducedMotion: 'reduce',
          });
          await ready(page, f.origin);
          if (mode === 'text200')
            await page.addStyleTag({ content: 'html{font-size:200%!important}' });
          if (mode === 'spacing')
            await page.addStyleTag({
              content:
                '.wg-programme *{line-height:1.5!important;letter-spacing:.12em!important;word-spacing:.16em!important}.wg-programme p{margin-bottom:2em!important}',
            });
          await page.addScriptTag({ content: source });
          const popups = ['page', 'Choose dates', 'Venues'];
          if (mode !== 'normal' && mode !== 'reflow') popups.push('Filters');
          for (const popup of popups) {
            if (popup === 'Filters') await page.evaluate(() => scrollTo(0, 1250));
            if (popup !== 'page')
              await page.getByRole('button', { name: popup, exact: true }).click();
            const violations = await page.evaluate(async () => {
              const r = await axe.run(document, {
                runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] },
              });
              return r.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) }));
            });
            assert.deepEqual(violations, [], `${mode}/${colorScheme}/${popup}`);
            assert(
              await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
              `${mode}/${colorScheme}/${popup} overflow`,
            );
            if (popup !== 'page') await page.keyboard.press('Escape');
          }
          if (mode === 'forced') {
            const bar = await page.locator('.wg-progress-track').evaluate((el) => ({
              border: getComputedStyle(el).borderTopStyle,
              track: getComputedStyle(el).backgroundColor,
              fill: getComputedStyle(el.firstElementChild).backgroundColor,
            }));
            assert.notEqual(bar.border, 'none');
            assert.notEqual(bar.track, bar.fill);
          }
          if (mode === 'text200')
            assert(
              await page
                .locator('.wg-progress-track')
                .evaluate((el) => el.getBoundingClientRect().height >= 2),
            );
          if (mode === 'reflow')
            assert.equal(
              await page
                .locator('.wg-list-progress')
                .evaluate((el) => getComputedStyle(el).position),
              'static',
            );
          assert.equal(
            await page
              .locator('.wg-progress-fill')
              .evaluate((el) => getComputedStyle(el).transitionDuration),
            '0s',
          );
          await page.close();
        }
    } finally {
      await f.close();
    }
  },
);
test(
  'production calendar and facets support keyboard navigation, discard and trusted focus return',
  { timeout: 60000 },
  async () => {
    const f = await fixture();
    try {
      for (const width of [320, 1280]) {
        const page = await f.browser.newPage({ viewport: { width, height: 900 } });
        await ready(page, f.origin);
        const original = page.url();
        const trigger = page.getByRole('button', { name: 'Choose dates', exact: true });
        await trigger.focus();
        await page.keyboard.press('Enter');
        const dialog = page.getByRole('dialog', { name: 'Choose dates', exact: true });
        assert(await dialog.isVisible());
        assert(
          await page.evaluate(() => Boolean(document.activeElement.closest('[role="dialog"]'))),
        );
        const dayButton = page.locator('.rdp-day_button[tabindex="0"]');
        await dayButton.focus();
        const before = await page.evaluate(() => document.activeElement.getAttribute('aria-label'));
        assert.match(before, /Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday/);
        await page.keyboard.press('ArrowRight');
        assert.notEqual(
          await page.evaluate(() => document.activeElement.getAttribute('aria-label')),
          before,
        );
        const next = await page.evaluate(() => document.activeElement.getAttribute('aria-label'));
        await page.keyboard.press('PageDown');
        assert.notEqual(
          await page.evaluate(() => document.activeElement.getAttribute('aria-label')),
          next,
        );
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
        assert(await trigger.evaluate((el) => el === document.activeElement));
        assert.equal(page.url(), original);
        const venues = page.getByRole('button', { name: 'Venues', exact: true });
        await venues.focus();
        await page.keyboard.press('Enter');
        const choice = page.getByRole('checkbox').first();
        await choice.focus();
        await page.keyboard.press('Space');
        assert(await choice.isChecked());
        await page.keyboard.press('Escape');
        await page.getByRole('dialog').waitFor({ state: 'hidden' });
        assert(await venues.evaluate((el) => el === document.activeElement));
        assert.equal(page.url(), original);
        await page.keyboard.press('Enter');
        assert.equal(await page.getByRole('checkbox').first().isChecked(), false);
        await page.keyboard.press('Escape');
        await page.close();
      }
    } finally {
      await f.close();
    }
  },
);

test(
  'self-removing filter actions return focus to a surviving useful control',
  { timeout: 60000 },
  async () => {
    const f = await fixture();
    try {
      for (const viewport of [
        { width: 1280, height: 900 },
        { width: 320, height: 256 },
      ]) {
        const page = await f.browser.newPage({ viewport });
        const focused = async (locator) =>
          assert(
            await locator.evaluate((el) => {
              const r = el.getBoundingClientRect();
              return el === document.activeElement && r.top >= 0 && r.bottom <= innerHeight;
            }),
          );
        await ready(page, f.origin);
        const search = page.getByRole('searchbox', { name: 'Search events or venues' });
        await search.fill('ble173-no-match');
        await page.getByRole('button', { name: 'Clear all', exact: true }).focus();
        await page.keyboard.press('Enter');
        await focused(search);
        await search.fill('ble173-no-match');
        await page.getByRole('button', { name: 'Show all events', exact: true }).focus();
        await page.keyboard.press('Enter');
        await focused(search);
        await search.fill('Berlin');
        await page.getByRole('button', { name: 'Clear search', exact: true }).focus();
        await page.keyboard.press('Enter');
        await focused(search);
        await page.getByRole('button', { name: 'Genre', exact: true }).click();
        await page.getByRole('checkbox', { name: 'Rock', exact: true }).click();
        await apply(page);
        await page.getByRole('button', { name: 'Remove Rock filter', exact: true }).focus();
        await page.keyboard.press('Enter');
        await focused(page.getByRole('button', { name: 'Genre', exact: true }));
        await page.close();
      }
    } finally {
      await f.close();
    }
  },
);

test(
  'search click and typing stay quiet while Tab focus and accessibility preferences keep an indicator',
  { timeout: 60000 },
  async () => {
    const f = await fixture();
    const outline = (field) => field.evaluate((el) => getComputedStyle(el).outlineStyle);
    try {
      for (const colorScheme of ['dark', 'light']) {
        const page = await f.browser.newPage({ colorScheme });
        await ready(page, f.origin);
        const search = page.getByRole('searchbox', { name: 'Search events or venues' });
        await search.click();
        assert.equal(await outline(search), 'none');
        await search.pressSequentially('Berlin');
        assert.equal(await outline(search), 'none');
        await page.keyboard.press('Tab');
        assert.notEqual(
          await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle),
          'none',
        );
        await page.keyboard.press('Shift+Tab');
        assert(await search.evaluate((el) => el === document.activeElement));
        assert.notEqual(await outline(search), 'none');
        await page.getByRole('button', { name: 'Venues', exact: true }).click();
        const venue = page.getByRole('searchbox', { name: 'Find a venue' });
        await venue.click();
        assert.equal(await outline(venue), 'none');
        await venue.pressSequentially('Astra');
        assert.equal(await outline(venue), 'none');
        await page.keyboard.press('Tab');
        await page.keyboard.press('Shift+Tab');
        assert(await venue.evaluate((el) => el === document.activeElement));
        assert.notEqual(await outline(venue), 'none');
        await page.keyboard.press('Escape');
        await page.close();
      }
      for (const preference of [{ forcedColors: 'active' }, { contrast: 'more' }]) {
        const page = await f.browser.newPage(preference);
        await ready(page, f.origin);
        const search = page.getByRole('searchbox', { name: 'Search events or venues' });
        await search.click();
        assert.notEqual(await outline(search), 'none');
        await page.close();
      }
      const touch = await f.browser.newPage({
        hasTouch: true,
        viewport: { width: 390, height: 844 },
      });
      await ready(touch, f.origin);
      const search = touch.getByRole('searchbox', { name: 'Search events or venues' });
      await search.tap();
      assert.equal(await outline(search), 'none');
      await touch.close();
    } finally {
      await f.close();
    }
  },
);
