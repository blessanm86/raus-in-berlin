import { existsSync } from 'node:fs';
import { RunIdSchema, type CollectionScope } from '@raus-in-berlin/events';
import { describe, expect, it } from 'vitest';
import { generatedProviders } from '../src/generated-venues/index.js';
import { digest } from '../src/maintenance/venue-data.js';

const programme = 'https://www.urbanspree.com/program/';
const gallery = 'https://www.urbanspree.com/galerie/current-exhibitions/';
const href = (slug: string) => `program/concerts/${slug}.html`;
const url = (path: string) => `https://www.urbanspree.com/${path}`;
const archive = (n: number) => (n === 1 ? programme : `${programme}?page=${n}`);
const html = (inner: string) => `<!DOCTYPE html><html><body><main>${inner}</main></body></html>`;
type Card = { title: string; date: string; clockOrEnd: string; path?: string; range?: true };
const card = (event: Card, isGallery = false) => {
  const anchor = `<a class="stealth card" data-slidertype="${isGallery ? 'slider-type01' : 'slider-typegrid'}" data-chunk="${event.range ? 'swipperTplCard_exhibit' : 'swipperTplCard_concert'}" ${event.path ? `href="${event.path}"` : ''}><p class="title">${event.title}</p><li class="infos">${event.date}</li><li class="infos">${event.clockOrEnd}</li></a>`;
  return isGallery ? anchor : `<div class="col">${anchor}</div>`;
};
const list = (n: number, ...cards: Card[]) =>
  html(
    `<div id="pdopage"><div id="output">${cards.map((row) => card(row)).join('')}</div><ul class="pagination"><li class="page-item active"><a>${n}</a></li><li class="page-item"><a href="program/?page=${n + 1}">»</a></li></ul></div>`,
  );
const exhibitions = (...cards: Card[]) =>
  html(
    `<h2>All <span>exhibitions</span></h2><div id="upcoming-events"><div id="output">${cards.map((row) => card(row, true)).join('')}</div></div>`,
  );
const dateBound: CollectionScope = { kind: 'date-bounded', from: '2026-12-05', to: null };
const old = (n: number) => ({
  title: `Archive ${n}`,
  date: 'Nov 25, 2026',
  clockOrEnd: '20:00',
  path: href(`past-${n}`),
});
const oldGallery = exhibitions({
  title: 'Closed exhibition',
  date: 'Nov 06, 2026',
  clockOrEnd: 'Nov 28, 2026',
  range: true,
  path: 'program/exhibitions/closed.html',
});
const upcoming = {
  title: 'Late night',
  date: 'Dec 05, 2026',
  clockOrEnd: '23:59',
  path: href('late-night'),
};
const ongoing = {
  title: 'Winter exhibition',
  date: 'Nov 01, 2026',
  clockOrEnd: 'Dec 05, 2026',
  range: true,
  path: 'program/exhibitions/winter.html',
} as const;

async function collectFixture(responses: Record<string, string | number>) {
  const registration = generatedProviders.find(
    ({ slug, active }) => slug === 'urban-spree' && active,
  );
  expect(registration, 'installed Urban Spree provider').toBeDefined();
  const { adapter } = await registration!.load();
  const requests: string[] = [];
  const outcome = await adapter.collect(
    { runId: RunIdSchema.parse('run:urban-spree-fixture'), scope: dateBound },
    {
      clock: () => '2026-12-04T23:30:00.000Z',
      transport: {
        async get(request, _signal, _budget, accept) {
          requests.push(request);
          expect(accept).toBe('html');
          const response = responses[request];
          if (response === undefined) throw new Error(`unexpected request ${request}`);
          const status = typeof response === 'number' ? response : 200;
          const body = typeof response === 'string' ? response : '';
          return {
            status,
            body: Buffer.from(body),
            url: request,
            contentType: 'text/html',
            attempts: 1,
            capture: { sha256: digest(body), bodyPath: 'unused', provenancePath: 'unused' },
          };
        },
      },
    },
  );
  return { disposition: outcome.disposition, source: outcome.sources[0]!, requests };
}

describe.skipIf(!process.env.GITHUB_ACTIONS && !existsSync('/var/run/docker.sock'))(
  'Urban Spree installed collector',
  () => {
    it('resets the cold streak for a range ending today, joins the gallery copy, and stops after two more cold pages', async () => {
      const { disposition, source, requests } = await collectFixture({
        [programme]: list(1, upcoming),
        [gallery]: exhibitions(ongoing),
        [archive(2)]: list(2, old(2)),
        [archive(3)]: list(3, ongoing),
        [archive(4)]: list(4, old(4)),
        [archive(5)]: list(5, old(5)),
      });
      expect(disposition).toBe('accepted');
      expect(requests).toEqual([
        programme,
        gallery,
        archive(2),
        archive(3),
        archive(4),
        archive(5),
      ]);
      expect(source.scopeEvidence.map((proof) => proof.url)).toEqual([gallery, archive(5)]);
      expect(source.observations).toHaveLength(2);
      const [concert, exhibition] = source.observations;
      expect(concert?.facts).toMatchObject({
        title: 'Late night',
        schedule: { show: { localDate: '2026-12-05', localTime: '23:59' } },
      });
      expect(exhibition?.facts).toMatchObject({
        title: 'Winter exhibition',
        schedule: {
          show: { localDate: '2026-12-05', localTime: null },
          end: { localDate: '2026-12-05' },
          rawDateText: 'Nov 01, 2026 – Dec 05, 2026',
        },
      });
      expect(exhibition?.evidence.map((item) => item.url)).toEqual([gallery, archive(3)]);
    }, 65_000);

    it('accepts a gallery-only range and a linkless card through BLE-441 fallbacks', async () => {
      const exhibit = {
        title: 'Gallery only',
        date: 'Nov 09, 2026',
        clockOrEnd: 'Dec 11, 2026',
        range: true,
      } as const;
      const { disposition, source, requests } = await collectFixture({
        [programme]: list(1, old(1)),
        [gallery]: exhibitions(exhibit),
        [archive(2)]: list(2, old(2)),
      });
      expect(disposition).toBe('accepted');
      expect(requests).toEqual([programme, gallery, archive(2)]);
      expect(source.observations).toHaveLength(1);
      expect(source.observations[0]!.facts).toMatchObject({
        title: 'Gallery only',
        locationIds: ['location:urban-spree'],
        schedule: { show: { localDate: '2026-12-05' }, end: { localDate: '2026-12-11' } },
      });
      expect(source.observations[0]!.eventUrl).toBe(programme);
      expect(source.diagnostics.map((item) => item.code)).toEqual(
        expect.arrayContaining(['event-url-fallback', 'room-fallback']),
      );
    }, 65_000);

    it('drops a missing title with card evidence without discarding four valid rows', async () => {
      const { disposition, source } = await collectFixture({
        [programme]: list(
          1,
          { ...upcoming, title: '', path: href('untitled') },
          ...Array.from({ length: 4 }, (_, i) => ({
            ...upcoming,
            title: `Valid ${i}`,
            path: href(`valid-${i}`),
          })),
        ),
        [gallery]: oldGallery,
        [archive(2)]: list(2, old(2)),
        [archive(3)]: list(3, old(3)),
      });
      expect(disposition).toBe('accepted');
      expect(source.observations.map(({ facts }) => facts.title).sort()).toEqual([
        'Valid 0',
        'Valid 1',
        'Valid 2',
        'Valid 3',
      ]);
      expect(source.diagnostics).toContainEqual(
        expect.objectContaining({
          code: 'row-dropped-missing-title',
          evidence: [expect.objectContaining({ url: programme, locator: 'row:1' })],
        }),
      );
    }, 65_000);

    it('joins only a truncated card, preserving the typed cancellation and date', async () => {
      const path = href('expanded-title');
      const detail = html(
        '<h1 class="title">CANCELLED - Expanded title with guest</h1><div class="ct-dates"><li class="infos">Dec 12, 2026</li></div>',
      );
      const rows = {
        [programme]: list(1, upcoming, {
          title: 'CANCELLED - Expanded title…',
          date: 'Dec 12, 2026',
          clockOrEnd: '19:00',
          path,
        }),
        [gallery]: oldGallery,
        [archive(2)]: list(2, old(2)),
        [archive(3)]: list(3, old(3)),
      };
      const accepted = await collectFixture({ ...rows, [url(path)]: detail });
      expect(accepted.disposition).toBe('accepted');
      expect(accepted.requests).toEqual([programme, gallery, archive(2), url(path), archive(3)]);
      expect(
        accepted.source.observations.find((entry) => entry.facts.lifecycle === 'cancelled')?.facts,
      ).toMatchObject({
        title: 'CANCELLED - Expanded title with guest',
        notices: [{ kind: 'cancellation', text: 'CANCELLED' }],
        schedule: { show: { localDate: '2026-12-12', localTime: '19:00' } },
      });
      const mismatch = await collectFixture({
        ...rows,
        [url(path)]: detail.replace('Dec 12, 2026', 'Dec 13, 2026'),
      });
      expect(mismatch.disposition).toBe('quarantined');
      expect(mismatch.source.diagnostics.map((item) => item.code)).toContain(
        'urban-spree-detail-mismatch',
      );
    }, 65_000);

    it('quarantines at the tenth All page without two consecutive quiet pages', async () => {
      const entries = Object.fromEntries(
        Array.from({ length: 10 }, (_, i) => [
          archive(i + 1),
          list(i + 1, i % 2 ? old(i) : { ...upcoming, path: href(`show-${i}`) }),
        ]),
      );
      const { disposition, source, requests } = await collectFixture({
        [gallery]: oldGallery,
        ...entries,
      });
      expect(disposition).toBe('quarantined');
      expect(requests).toEqual([
        programme,
        gallery,
        ...Array.from({ length: 9 }, (_, i) => archive(i + 2)),
      ]);
      expect(source.scopeComplete).toBe(false);
      expect(source.diagnostics.map((item) => item.code)).toContain(
        'parse-urban-spree-no-quiet-tail-within-ten-pages',
      );
    }, 65_000);

    it('quarantines if the second partition layout is not recognized', async () => {
      const { disposition, source, requests } = await collectFixture({
        [programme]: list(1, upcoming),
        [gallery]: html('<div>No verified programme</div>'),
      });
      expect(disposition).toBe('quarantined');
      expect(requests).toEqual([programme, gallery]);
      expect(source.diagnostics.map((item) => item.code)).toContain('urban-spree-gallery-section');
    }, 65_000);
  },
);
