import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { RunIdSchema } from '@raus-in-berlin/events';
import { collectPfefferbergSource } from '../src/venues/pfefferberg-theater/adapter.js';
import { GLASPALAST, pfefferbergRegistry } from '../src/venues/pfefferberg-theater/definition.js';
import { hash } from '../src/venues/pfefferberg-theater/html.js';

const { captureTime, date, rows, retiredHead, retiredCopies, controlFragments } = JSON.parse(
  readFileSync(
    new URL('./fixtures/pfefferberg-audit/retired-glaspalast-2026-12-05.json', import.meta.url),
    'utf8',
  ),
);
const [past, other] = rows;
const source = pfefferbergRegistry.sources.find((s) => s.servedLocationIds.includes(GLASPALAST))!;
const [entry] = source.entryUrls;
const { contexts } = JSON.parse(
  readFileSync(new URL('./fixtures/pfefferberg-audit/context.json', import.meta.url), 'utf8'),
);
const nav = contexts.find((context: { kind: string }) => context.kind === 'navigation').html;
const { calendars } = JSON.parse(
  readFileSync(new URL('./fixtures/pfefferberg-audit/inventory.json', import.meta.url), 'utf8'),
);
const heading = calendars.find((calendar: { url: string }) => calendar.url === entry).heading;
const escape = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
const cards = [past, other]
  .map(
    (row) =>
      `<div class="event eventyear-2026 eventmonth-12 eventday-5 eventid-${row.productionId}" id="${row.id}" data-searchid="${row.productionId}"><a href="${escape(row.url)}"><h3>${escape(row.title)}</h3><p class="big time">${row.localTime}</p></a></div>`,
  )
  .join('');
const listing = `<html><body><nav>${nav}</nav><main><h4>${heading}</h4><div class="content-calendar"><div class="month-switch" id="month-switch-2027-5"><a class="month-trigger" data-year="2027" data-month="5">Mai 2027</a></div></div><select></select>${cards}</main></body></html>`;
const detail = (head: string, copies: string[]) =>
  `<html><head>${head}</head><body><main>${copies.map((body) => `<div class="event-detail">${body}</div>`).join('')}</main></body></html>`;
const retired = detail(retiredHead, retiredCopies);
const activeCopy = `<div>${controlFragments.slice(2).join('')}<p>Explicitly synthetic fixture description.</p></div>`;
const active = detail(controlFragments.slice(0, 2).join(''), [activeCopy, activeCopy]);

it.each(['retired', 'systemic'] as const)(
  'preserves coverage semantics for %s detail',
  async (scenario) => {
    const responses = new Map<string, string>([
      [entry!, listing],
      [past.url, retired],
      [other.url, active],
    ]);
    if (scenario === 'systemic') responses.delete(past.url);
    const requests: string[] = [];
    const outcome = await collectPfefferbergSource(
      {
        runId: RunIdSchema.parse('run:ble457-pfefferberg'),
        scope: { kind: 'date-bounded', from: date, to: null },
      },
      source,
      {
        clock: () => captureTime,
        transport: {
          async get(url: string) {
            requests.push(url);
            const html = responses.get(url);
            if (!html) throw Error('Required detail response unavailable');
            return {
              url,
              status: 200,
              contentType: 'text/html',
              body: Buffer.from(html),
              attempts: 1,
              capture: { sha256: hash(html), bodyPath: 'unused', provenancePath: 'unused' },
            };
          },
        },
      },
    );
    expect(requests).toEqual([entry, past.url, other.url]);
    expect(
      outcome.observations.map(({ identity, facts }) => [
        identity.nativePerformanceId,
        facts.schedule.show?.localDate,
        facts.schedule.show?.localTime,
      ]),
    ).toEqual([['eventdate:26743', '2026-12-05', '16:30']]);
    expect(outcome.scopeComplete, JSON.stringify(outcome.diagnostics)).toBe(scenario === 'retired');
    expect(outcome.status).toBe(scenario === 'retired' ? 'success' : 'partial');
    if (scenario === 'retired') {
      expect(outcome.diagnostics).toContainEqual(
        expect.objectContaining({
          code: 'past-selected-slot-retired',
          evidence: [expect.objectContaining({ url: past.url, captureHash: hash(retired) })],
        }),
      );
      expect(outcome.diagnostics.some(({ code }) => code.startsWith('row-dropped-'))).toBe(false);
    }
  },
);
