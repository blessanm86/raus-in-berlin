import { readFileSync } from 'node:fs';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import { RunIdSchema } from '@raus-in-berlin/events';
import { MasterSchema } from '../src/storage/master.js';
import { emptyIdentityState } from '../src/events/identity.js';
import { emptyLifecycleState } from '../src/events/lifecycle-state.js';
import { collect } from '../src/collector/collect.js';
import { createSchokoladenParser, schokoladenAdapter } from '../src/venues/schokoladen/adapter.js';
import { CALENDAR, HOME, schokoladenRegistry } from '../src/venues/schokoladen/definition.js';
import { hash } from '../src/venues/schokoladen/normalize.js';
const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/schokoladen-lesung/reading.json', import.meta.url), 'utf8'),
);
function parse(html = fixture.eventHTML) {
  const parser = createSchokoladenParser({
    runId: RunIdSchema.parse('run:lesung'),
    timestamp: '2026-10-18T00:00:00Z',
  });
  const response = (url: string, body: string) => ({
    url,
    status: 200,
    contentType: url === CALENDAR ? 'application/json' : 'text/html',
    body: Buffer.from(body),
    attempts: 1,
    capture: {
      sha256: hash(body),
      bodyPath: '/fixture/body',
      provenancePath: '/fixture/provenance',
    },
  });
  parser.parse(response(CALENDAR, JSON.stringify([fixture.feedRow])));
  return parser.parse(response(HOME, html)).observations[0]!;
}
it('preserves exact archived Lesung timing and Berlin UTC offsets', () => {
  const row = parse();
  expect(row.identity.productionId).toBe('8004');
  expect(row.facts.schedule.show).toMatchObject({
    localDate: '2026-10-18',
    localTime: '20:00',
    instant: '2026-10-18T18:00:00.000Z',
    offset: '+02:00',
  });
  expect(row.facts.schedule.doors).toMatchObject({
    localTime: '19:00',
    instant: '2026-10-18T17:00:00.000Z',
  });
  expect(row.facts.schedule.show!.rawText).toContain('20:00 Lesung');
});
it('accepts legal wrappers inside the existing timing field', () => {
  const row = parse(
    fixture.eventHTML.replace(
      '20:00 Lesung',
      '<div><span>20:00</span> <strong>Lesung</strong></div>',
    ),
  );
  expect(row.facts.schedule.show!.localTime).toBe('20:00');
  expect(row.facts.schedule.doors!.localTime).toBe('19:00');
});
it.each(['20:00 DJ', '20:00 Lesungen', '20:00 Vorlesung', 'Lesungskonzert 20:00'])(
  'does not infer a show from a DJ or unrelated label: %s',
  (timing) => {
    const row = parse(fixture.eventHTML.replace('20:00 Lesung', timing));
    expect(row.facts.schedule.show!.localTime).toBeNull();
    expect(row.facts.schedule.doors!.localTime).toBe('19:00');
  },
);
it('never borrows reading times from biographies or chooses between conflicting optional clocks', () => {
  const html = fixture.eventHTML.replace('20:00 Lesung', '');
  expect(
    parse(
      html.replace(
        'event-description">',
        'event-description"><p>Biography: 20:00 Lesung, 21:00 Show, 22:00 DJ.</p>',
      ),
    ).facts.schedule.show!.localTime,
  ).toBeNull();
  const row = parse(fixture.eventHTML.replace('20:00 Lesung', '20:00 Lesung / Show21:00'));
  expect(row.facts.schedule).toMatchObject({
    show: { localDate: '2026-10-18', localTime: null },
    doors: { localTime: '19:00' },
  });
});
it('rejects a valid v1 registry master before source I/O instead of silently migrating', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'lesung-old-'));
  try {
    const old = structuredClone(schokoladenRegistry);
    old.sources[0]!.adapterVersion = 'schokoladen-calendar-html-v1';
    old.providers[0]!.coverageContractVersion = 'schokoladen-calendar-html-v1';
    const master = MasterSchema.parse({
      schemaVersion: 1,
      revision: 1,
      venues: old.venues,
      locations: old.locations,
      registry: old,
      sourceOccurrences: [],
      occurrences: [],
      revisions: [],
      runs: [],
      identity: emptyIdentityState(),
      lifecycle: emptyLifecycleState(),
    });
    const path = join(directory, 'master.json');
    await writeFile(path, JSON.stringify(master));
    const before = await readFile(path);
    const createRuntime = vi.fn(async () => {
      throw Error('Must not dispatch');
    });
    const result = await collect(
      {},
      {
        registry: schokoladenRegistry,
        adapters: { 'provider:schokoladen': schokoladenAdapter },
        clock: () => '2026-10-29T00:00:00Z',
        createRuntime,
        paths: {
          masterPath: path,
          reportDirectory: join(directory, 'runs'),
          captureDirectory: join(directory, 'captures'),
          ledgerDirectory: join(directory, 'ledgers'),
        },
      },
    );
    expect(result.exitCode).toBe(1);
    expect(createRuntime).not.toHaveBeenCalled();
    expect(await readFile(path)).toEqual(before);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
