import { readFileSync } from 'node:fs';
import { vi } from 'vitest';
import { tenProviderFixture } from './ten-provider-fixture.js';
import { graph as lidoGraph } from '../lido-fixture.js';
import { graph as biNuuGraph } from '../bi-nuu-fixture.js';
import {
  milestoneThreeCandidateRegistry as registry,
  milestoneThreeCandidateAdapters as adapters,
} from '../../src/venues/milestone-three-candidate.js';
import { HOME as PRIVAT } from '../../src/venues/privatclub/definition.js';
import { HOME as COLUMBIA } from '../../src/venues/columbia-theater/definition.js';
import { HOME as GRETCHEN } from '../../src/venues/gretchen/definition.js';
import { SourceTransport } from '../../src/sources/transport.js';
const load = (name: string) =>
  JSON.parse(readFileSync(new URL('../fixtures/' + name + '/cases.json', import.meta.url), 'utf8'));
/** Finite synthetic complete envelopes around original selected fields. These are NOT native/full-source coverage evidence. */
export async function fifteenProviderFixture() {
  const previous = await tenProviderFixture('2026-11-18T19:30:00.000Z'),
    graph = new Map<string, string | Uint8Array>([...lidoGraph(), ...biNuuGraph()]);
  const privatclubEnvelope = (
    rows: any[],
    next: string | null = null,
    previous: string | null = null,
  ) =>
    `<!doctype html><html><body><section class="programm">${rows.map((r) => `<div id="id_${r.id}" class="event_wrapper">${r.header}${r.detail}</div><script type="application/ld+json">${JSON.stringify([r.json])}</script>`).join('')}<section class="footer"><div class="footer_nav">${previous ? `<a href="${previous}">Vorherige Events</a>` : ''}${next ? `<a href="${next}">Nächste Events</a>` : ''}</div></section></section></body></html>`;
  graph.set(PRIVAT, privatclubEnvelope(load('privatclub').filter((r: any) => r.id === '21518')));
  function columbiatheaterEnvelope(cases: any[]) {
    return `<!doctype html><html><head><link rel="canonical" href="${COLUMBIA}"></head><body><section class="events">${cases.map((c) => c.card).join('')}</section><footer class="site-footer"></footer><script>const events = ${JSON.stringify(cases.map((c) => c.selected))};</script></body></html>`;
  }
  graph.set(COLUMBIA, columbiatheaterEnvelope(load('columbia-theater')));
  function gretchenEnvelope(cases: any[]) {
    return `<!doctype html><html><body><div id="main"><div class="dates">${cases.map((c) => `<div class="gig"><div class="gig_top">${c.date}<span class="img">${c.badge.join('')}</span></div><div class="gig_main"><div class="scroll nano"><div class="text nano-content">${c.title}${c.rooms.join('')}${c.lineups.join('')}</div></div></div><p class="footer">${c.promoter}</p></div>`).join('')}</div></div><div id="footer"></div></body></html>`;
  }
  graph.set(GRETCHEN, gretchenEnvelope(load('gretchen')));
  let failed: string | null = null,
    runs = 0;
  const fetch = vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url === failed)
      return new Response('Controlled provider failure', {
        status: 503,
        headers: { 'content-type': 'text/html' },
      });
    const body = graph.get(url);
    if (body !== undefined)
      return new Response(typeof body === 'string' ? body : Buffer.from(body), {
        headers: { 'content-type': 'text/html' },
      });
    if (
      [
        'www.lido-berlin.de',
        'privatclub-berlin.de',
        'columbia-theater.de',
        'binuu.de',
        'www.gretchen-club.de',
      ].includes(new URL(url).hostname)
    )
      throw Error('Unlisted controlled M3 route');
    return previous.fetch(input);
  });
  const services = {
    ...previous.services,
    registry,
    adapters,
    allocateRunId: () => `run:m3-fifteen-${++runs}`,
    createRuntime: (c: Parameters<NonNullable<typeof previous.services.createRuntime>>[0]) => ({
      clock: previous.services.clock,
      transport: new SourceTransport({
        runId: c.runId,
        allowedHosts: [...new Set(c.registry.sources.flatMap((s) => s.allowedHosts))],
        captureRoot: previous.services.paths.captureDirectory,
        ...c.sourceRuntime,
        fetch,
        now: () => Date.parse(previous.services.clock()),
        sleep: async () => {},
      }),
    }),
  };
  return {
    ...previous,
    services,
    fetch,
    fail: (url: string) => {
      failed = url;
    },
  };
}
