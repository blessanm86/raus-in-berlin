import { bindSourceTransport } from '../../sources/bind-transport.js';
import { parseHtml } from '../../parsing/html.js';
import { z } from 'zod';
import {
  SourceOutcomeSchema,
  type Diagnostic,
  type SourceOutcome,
  type ProviderAdapter,
  type RunId,
  type CollectionScope,
  type EvidenceRef,
  type SourceOccurrence,
} from '@raus-in-berlin/events';
import type { ParsedPage } from '../../sources/coverage.js';
import { crawlLegacyCoverage as crawlSource } from '../../sources/legacy-coverage.js';
import { gateLegacyProviders } from '../../parsing/event-rows.js';
import { SourceError, type SourceTransport, type SourceResult } from '../../sources/transport.js';
import { providerStageSync, type ProviderSignals } from '../../observability/signals.js';
import { CALENDAR, HOME, LOCATION, SOURCE, VERSION, schokoladenRegistry } from './definition.js';
import {
  FeedRowSchema,
  attr,
  named,
  hasClass,
  nodes,
  clean,
  plain,
  time,
  normalize,
  type HTMLRow,
  type FeedRow,
} from './normalize.js';
export interface SchokoladenServices {
  transport: Pick<SourceTransport, 'get'>;
  clock: () => string;
  referenceTime?: string;
  telemetry?: ProviderSignals;
  signal?: AbortSignal;
  previous?: SourceOutcome;
  previousSources?: ReadonlyMap<string, SourceOutcome>;
}
const fail = (code: string): never => {
  throw new SourceError('policy', code);
};
const matchTitle = (title: string) => title.normalize('NFKC').replace(/\s+/g, ' ').trim();
const matchKey = (date: string, title: string) => JSON.stringify([date, matchTitle(title)]);
function programmeURL(href: string): string {
  let url: URL;
  try {
    url = new URL(href, HOME);
  } catch {
    return fail('invalid-programme-link');
  }
  if (
    url.origin !== new URL(HOME).origin ||
    url.pathname !== '/' ||
    url.hash ||
    url.username ||
    url.password ||
    url.searchParams.getAll('page').length !== 1 ||
    [...url.searchParams.keys()].some((k) => k !== 'page') ||
    !/^\d+$/.test(url.searchParams.get('page') ?? '')
  )
    fail('unexpected-programme-link');
  const n = Number(url.searchParams.get('page'));
  if (!Number.isSafeInteger(n) || n < 1) fail('invalid-programme-page');
  return n === 1 ? HOME : `${HOME}?page=${n}`;
}
function ticket(href: string): string | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    [...url.searchParams.keys()].some((k) =>
      /token|secret|password|signature|api.?key|authorization/i.test(k),
    )
  )
    return null;
  return url.href;
}
/** Invocation-local inventory and graph proof. No models, state writes or modal enrichment. */
export function createSchokoladenParser(input: { runId: RunId; timestamp: string }) {
  let feed: Map<string, FeedRow> | null = null;
  let pageNumber = 0;
  let advertisedLast = 1;
  let duplicates = 0;
  const html = new Map<string, HTMLRow>();
  const proofs: EvidenceRef[] = [];
  const candidates: SourceOccurrence[] = [];
  const warnings: Diagnostic[] = [];
  const optionalWarnings: Diagnostic[] = [];
  const refresh = (terminal: boolean) => {
    candidates.length = 0;
    warnings.splice(0, warnings.length, ...optionalWarnings);
    const matched = new Set<HTMLRow>();
    const pairs: [FeedRow, HTMLRow][] = [];
    const unmatched: FeedRow[] = [];
    for (const row of feed?.values() ?? []) {
      const page = html.get(matchKey(row.date, plain(row.title)));
      if (page && row.date) {
        matched.add(page);
        pairs.push([row, page]);
      } else unmatched.push(row);
    }
    if (terminal)
      for (const row of unmatched) {
        const title = matchTitle(plain(row.title));
        const possible = [...html.values()].filter(
          (p) => !matched.has(p) && matchTitle(p.title) === title,
        );
        if (
          unmatched.filter((r) => matchTitle(plain(r.title)) === title).length !== 1 ||
          possible.length !== 1 ||
          (row.date && possible[0]!.date)
        )
          continue;
        const page = possible[0]!;
        matched.add(page);
        pairs.push([row, page]);
      }
    for (const [row, page] of pairs) {
      const value = normalize(row, page, [...proofs], input.timestamp, (d) => warnings.push(d));
      if (Array.isArray(value)) warnings.push(...value);
      else {
        candidates.push(value);
        if (value.facts.schedule.show?.localTime === null)
          warnings.push({
            code: 'missing-show-time',
            message: 'Published performance date has no usable Berlin clock time',
            evidence: [page.evidence],
          });
      }
    }
    return matched.size;
  };
  return {
    get candidates() {
      return candidates;
    },
    get warnings() {
      return warnings;
    },
    get duplicateCount() {
      return duplicates;
    },
    parse(page: SourceResult): ParsedPage {
      const evidence: EvidenceRef = {
        sourceId: SOURCE,
        runId: input.runId,
        url: page.url,
        captureHash: page.capture.sha256,
        locator:
          page.url === CALENDAR ? 'calendar-all-published' : `programme-page-${pageNumber + 1}`,
        excerpt: null,
      };
      const raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(page.body);
      if (page.url === CALENDAR) {
        if (feed) fail('repeated-calendar-inventory');
        if (!page.contentType?.includes('application/json')) fail('non-json-calendar');
        const rows = z.array(FeedRowSchema).parse(JSON.parse(raw));
        feed = new Map();
        for (const row of rows) {
          if (row.date) time(row.date, null, row.date);
          const key = JSON.stringify([row.id, row.date]);
          const existing = feed.get(key);
          if (existing) {
            if (JSON.stringify(existing) !== JSON.stringify(row))
              fail('contradictory-calendar-row');
            duplicates++;
            continue;
          }
          const markup = parseHtml(row.markup);
          const native = nodes(markup, (n) => attr(n, 'data-event-id') !== undefined);
          if (native.length !== 1 || attr(native[0]!, 'data-event-id') !== String(row.id))
            fail('calendar-native-id-mismatch');
          feed.set(key, row);
        }
        if (
          new Set([...feed.values()].map((r) => matchKey(r.date, plain(r.title)))).size !==
          feed.size
        )
          fail('ambiguous-calendar-html-match');
        proofs.push(evidence);
        return {
          observations: [],
          links: [{ url: HOME, kind: 'page' }],
          termination: null,
          emptyEvidence: false,
          hydrationMatched: true,
          scopeProven: false,
          locationIds: [],
          evidenceLocator: evidence.locator,
        };
      }
      if (!feed) fail('calendar-required-first');
      const number = page.url === HOME ? 1 : Number(new URL(page.url).searchParams.get('page'));
      if ((page.url !== HOME && programmeURL(page.url) !== page.url) || number !== pageNumber + 1)
        fail('nonsequential-programme-page');
      if (!page.contentType?.includes('text/html')) fail('non-html-programme');
      const document = parseHtml(raw);
      const blocks = nodes(document, (n) => hasClass(n, 'event'));
      const seenThisPage = new Set<string>();
      const links = nodes(document, (n) => named(n, 'a'));
      const nextLinks = links.filter((n) => (attr(n, 'rel') ?? '').split(/\s+/).includes('next'));
      if (nextLinks.length > 1) fail('multiple-next-links');
      const next = nextLinks.length ? programmeURL(attr(nextLinks[0]!, 'href') ?? '') : null;
      if (next && next !== `${HOME}?page=${number + 1}`) fail('nonsequential-next-link');
      for (const link of links) {
        const href = attr(link, 'href') ?? '';
        let advertised: URL;
        try {
          advertised = new URL(href, HOME);
        } catch {
          continue;
        }
        if (
          advertised.origin === new URL(HOME).origin &&
          advertised.pathname === '/' &&
          [...advertised.searchParams.keys()].some((key) => key.toLowerCase() === 'page')
        ) {
          const n = Number(new URL(programmeURL(href)).searchParams.get('page') ?? 1);
          advertisedLast = Math.max(advertisedLast, n);
        }
      }
      proofs.push(evidence);
      for (const [index, block] of blocks.entries()) {
        const dated = nodes(
          block,
          (n) => attr(n, 'data-event-date') !== undefined || /^e\d{8}$/.test(attr(n, 'id') ?? ''),
        );
        const titles = nodes(block, (n) => named(n, 'h2'));
        if (dated.length > 1 || titles.length !== 1) fail('invalid-event-block');
        const fields = dated[0] ?? block,
          anchor = attr(fields, 'id') ?? '',
          dateAttribute = attr(fields, 'data-event-date') ?? '';
        const date =
          dateAttribute ||
          (/^e\d{8}$/.test(anchor)
            ? `${anchor.slice(1, 5)}-${anchor.slice(5, 7)}-${anchor.slice(7, 9)}`
            : '');
        if (date) time(date, null, date);
        const linksToDates = nodes(
          block,
          (n) => named(n, 'a') && /^#e\d{8}$/.test(attr(n, 'href') ?? ''),
        );
        if (
          (anchor && anchor !== `e${date.replaceAll('-', '')}`) ||
          linksToDates.some((n) => attr(n, 'href') !== `#e${date.replaceAll('-', '')}`)
        )
          fail('invalid-date-anchor');
        const title = clean(titles[0]!);
        const key = matchKey(date, title);
        if (html.has(key) || seenThisPage.has(key)) fail('repeated-programme-row');
        seenThisPage.add(key);
        const facts = nodes(fields, (n) => hasClass(n, 'event-facts'));
        if (facts.length > 1) fail('ambiguous-event-facts');
        const timeLabels = facts[0]
          ? nodes(facts[0], (n) => named(n, 'strong') && clean(n) === 'Time')
          : [];
        // The source omits closing p tags; a legal wrapper may become a sibling after HTML normalization. Stay inside this event's facts, bounded by its next Links label.
        const timing =
          timeLabels.length === 1
            ? (clean(facts[0]!)
                .split(/\bTime\b/)[1]
                ?.split(/\bLinks\b/)[0]
                ?.trim() ?? '')
            : '';
        const descriptions = nodes(fields, (n) => hasClass(n, 'event-description'));
        if (descriptions.length > 1) fail('ambiguous-event-description');
        const categories = nodes(block, (n) => hasClass(n, 'category'));
        if (categories.length > 1) fail('ambiguous-category');
        const subtitles = nodes(block, (n) => hasClass(n, 'subtitle'));
        const rowEvidence = {
          ...evidence,
          locator: date
            ? `programme-page-${number}/#e${date.replaceAll('-', '')}`
            : `row:${index + 1}`,
        };
        const warn = (code: string, message: string) =>
          optionalWarnings.push({ code, message, evidence: [rowEvidence] });
        const tickets = facts[0]
          ? nodes(facts[0], (n) => named(n, 'a') && hasClass(n, 'ticket-btn')).map((n) =>
              ticket(attr(n, 'href') ?? ''),
            )
          : [];
        if (tickets.includes(null)) warn('unparseable-ticket', 'Unusable optional ticket URL');
        if (!descriptions.length) warn('missing-description', 'No published event description');
        html.set(key, {
          date,
          hasOwnAnchor: !!anchor,
          title,
          category: categories[0] ? clean(categories[0]) : null,
          subtitle: subtitles[0] ? clean(subtitles[0]) : null,
          description: descriptions[0] ? clean(descriptions[0]) : '',
          paragraphs: descriptions[0]
            ? nodes(descriptions[0], (n) => named(n, 'p')).map(clean)
            : [],
          time: timing,
          ticketUrls: [...new Set(tickets.filter((u) => u !== null))],
          evidence: rowEvidence,
          listingIndex: index + 1,
        });
      }
      pageNumber = number;
      const matched = refresh(!next);
      if (next) {
        if (!blocks.length) fail('empty-intermediate-page');
        return {
          observations: [],
          links: [{ url: next, kind: 'page' }],
          termination: null,
          emptyEvidence: false,
          hydrationMatched: true,
          scopeProven: false,
          locationIds: [],
          evidenceLocator: evidence.locator,
        };
      }
      if (number < advertisedLast) fail('missing-advertised-page');
      if (html.size !== feed!.size || matched !== feed!.size)
        fail('calendar-programme-inventory-mismatch');
      // Source agreement proves inventory; normalization must account for every matched pair.
      const dropped = warnings.filter(({ code }) => code.startsWith('row-dropped-')).length;
      if (candidates.length + dropped !== matched) fail('unaccounted-programme-performance');
      const explicitEmpty =
        !feed!.size &&
        /\bKeine (?:Veranstaltungen|Events)\b|\bNo (?:upcoming )?events\b/i.test(clean(document));
      if (!feed!.size && !explicitEmpty) fail('unexplained-empty-programme');
      return {
        observations: candidates,
        links: [],
        termination: explicitEmpty ? 'explicit-empty' : 'source-end',
        emptyEvidence: explicitEmpty,
        hydrationMatched: true,
        scopeProven: true,
        locationIds: [LOCATION],
        evidenceLocator: evidence.locator,
      };
    },
  };
}
export async function collectSchokoladenSource(
  request: { runId: RunId; scope: CollectionScope },
  services: SchokoladenServices,
  limits: { maxRequests?: number; maxDurationMs?: number } = {},
): Promise<SourceOutcome> {
  const startedAt = services.clock();
  const parser = createSchokoladenParser({
    runId: request.runId,
    timestamp: services.referenceTime ?? startedAt,
  });
  const diagnostics: SourceOutcome['diagnostics'] = [];
  const previous = services.previousSources?.get(SOURCE) ?? services.previous;
  const source = { ...schokoladenRegistry.sources[0]!, ...limits };
  const outcome = await crawlSource(
    {
      ...request,
      source,
      fixture: {
        adapterVersion: VERSION,
        passed: true,
        reference: 'schokoladen-audit/manifest.json + schokoladen-adapter.test.ts',
      },
      ...(previous ? { previous } : {}),
    },
    {
      now: () => Date.parse(services.clock()),
      transport: bindSourceTransport(services.transport, { signal: services.signal }),
      parse: (page) => {
        try {
          return providerStageSync(services.telemetry, 'extraction', () => parser.parse(page), {
            sourceId: SOURCE,
            adapterVersion: VERSION,
          });
        } catch (error) {
          const code =
            error instanceof SourceError && /^[a-z-]+$/.test(error.message)
              ? error.message
              : 'invalid-source-layout';
          diagnostics.push({
            code,
            message: code.replaceAll('-', ' '),
            evidence: [
              {
                sourceId: SOURCE,
                runId: request.runId,
                url: page.url,
                captureHash: page.capture.sha256,
                locator: 'rejected-programme-page',
                excerpt: null,
              },
            ],
          });
          throw error;
        }
      },
    },
  );
  outcome.diagnostics.push(...diagnostics, ...parser.warnings);
  if (outcome.status !== 'success' && parser.candidates.length) {
    outcome.observations = parser.candidates;
    for (const partition of outcome.partitions) partition.recordCount = parser.candidates.length;
  }
  for (const partition of outcome.partitions) partition.duplicateCount += parser.duplicateCount;
  if (outcome.observations.some((o) => !o.facts.locationIds.length)) {
    outcome.diagnostics.push({
      code: 'unresolved-relocation-location',
      message: 'Explicit relocation retains unknown target location',
      evidence: outcome.observations
        .filter((o) => !o.facts.locationIds.length)
        .flatMap((o) => o.evidence.slice(0, 1)),
    });
    outcome.status = 'partial';
    outcome.scopeComplete = false;
    outcome.scopeEvidence = [];
    for (const partition of outcome.partitions) partition.complete = false;
  }
  outcome.startedAt = startedAt;
  outcome.finishedAt = services.clock();
  return providerStageSync(
    services.telemetry,
    'validation',
    () => SourceOutcomeSchema.parse(outcome),
    { sourceId: SOURCE, adapterVersion: VERSION },
  );
}
export const schokoladenAdapter: ProviderAdapter<SchokoladenServices> = {
  definition: schokoladenRegistry.providers[0]!,
  async collect(request, services) {
    const source = await collectSchokoladenSource(request, services);
    return providerStageSync(
      services.telemetry,
      'validation',
      () =>
        gateLegacyProviders({
          registry: schokoladenRegistry,
          ...request,
          startedAt: source.startedAt,
          finishedAt: source.finishedAt,
          sources: [source],
        })[0]!,
      { sourceId: SOURCE, adapterVersion: VERSION },
    );
  },
};
