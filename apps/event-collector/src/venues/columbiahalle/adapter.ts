import { bindSourceTransport } from '../../sources/bind-transport.js';
import {
  SourceOutcomeSchema,
  type SourceOutcome,
  type SourceDefinition,
  type ProviderAdapter,
  type RunId,
  type CollectionScope,
  type EvidenceRef,
  type SourceOccurrence,
} from '@raus-in-berlin/events';
import {
  crawlLegacySource as crawlSource,
  type ParsedPageWithNotices as ParsedPage,
} from '../../parsing/notices.js';
import { droppedRow, gateLegacyProviders } from '../../parsing/event-rows.js';
import { SourceError, type SourceTransport, type SourceResult } from '../../sources/transport.js';
import { providerStageSync, type ProviderSignals } from '../../observability/signals.js';
import { columbiahalleRegistry, DE, EN, VERSION, SOURCE, LOCATION } from './definition.js';
import { parseProgramme, normalize, literalDate, type Row } from './normalize.js';
import { fail } from './html.js';
export interface ColumbiahalleServices {
  transport: Pick<SourceTransport, 'get'>;
  clock: () => string;
  referenceTime?: string;
  signal?: AbortSignal;
  telemetry?: ProviderSignals;
  previousSources?: ReadonlyMap<string, SourceOutcome>;
}
const inScope = (row: Row, scope: CollectionScope) =>
  !row.date ||
  scope.kind === 'all-published' ||
  ((scope.from === null || row.date >= scope.from) && (scope.to === null || row.date <= scope.to));
const comparison = (r: Row) =>
  JSON.stringify([
    r.calendar,
    r.meaning,
    r.changes.map(({ from, to, priorLocationName }) => ({ from, to, priorLocationName })),
    r.history.map((n) => literalDate(n.match(/\d{2}\.\d{2}\.\d{4}/)![0])),
  ]);
export function createColumbiahalleParser(
  source: SourceDefinition,
  runId: RunId,
  timestamp: string,
  scope: CollectionScope,
) {
  const roots = new Map<string, Row[]>(),
    proofs: EvidenceRef[] = [];
  let complete = false,
    candidates: SourceOccurrence[] = [];
  return {
    get candidates() {
      return candidates;
    },
    closure: () => complete,
    parse(page: SourceResult): ParsedPage {
      if (page.status !== 200 || !page.contentType?.includes('text/html'))
        fail('non-html-source-response');
      if (![DE, EN].includes(page.url) || roots.has(page.url))
        fail('unexpected-programme-response');
      const evidence: EvidenceRef = {
        sourceId: source.id,
        runId,
        url: page.url,
        captureHash: page.capture.sha256,
        locator: 'complete-unfiltered-programme',
        excerpt: null,
      };
      const rows = parseProgramme(page.body, page.url === DE ? 'de' : 'en', evidence);
      roots.set(page.url, rows);
      proofs.push(evidence);
      const union = new Map((roots.get(DE) ?? []).map((r) => [r.id, r]));
      for (const row of roots.get(EN) ?? []) {
        const before =
          union.get(row.id) ?? [...union.values()].find((r) => r.calendar === row.calendar);
        if (
          before &&
          (comparison(before) !== comparison(row) ||
            (before.relocation &&
              row.relocation &&
              before.relocation.priorLocationName !== row.relocation.priorLocationName) ||
            (before.title && row.title && before.title !== row.title) ||
            (before.date && row.date && before.date !== row.date) ||
            (before.id !== row.id &&
              !(before.id.startsWith('fallback:') || row.id.startsWith('fallback:'))))
        )
          fail('language-performance-conflict');
        if (!before) union.set(row.id, row);
        // Both roots must agree on the performance, not on the language or presence of free text.
        else {
          const warnings = [...before.warnings, ...row.warnings];
          const clock = (field: 'doors' | 'show') => {
            if (before[field] === row[field]) return before[field];
            if (before[field] && row[field])
              warnings.push({
                code: `conflicting-${field}-time`,
                message: `Official language pages disagree on the optional ${field} time`,
                evidence: [before.evidence, row.evidence],
              });
            return null;
          };
          const bestLink =
            before.id.startsWith('fallback:') && !row.id.startsWith('fallback:') ? row : before;
          if (before.id !== bestLink.id) union.delete(before.id);
          union.set(bestLink.id, {
            ...before,
            id: bestLink.id,
            eventUrl: bestLink.eventUrl,
            title: before.title || row.title,
            date: before.date || row.date,
            doors: clock('doors'),
            show: clock('show'),
            warnings,
            relocation: before.relocation ?? row.relocation,
            unknownBadges: [
              ...before.unknownBadges,
              ...row.unknownBadges.filter(
                (n) => !before.unknownBadges.some((m) => m.text === n.text),
              ),
            ],
          });
        }
      }
      // Retain diagnostic candidates after the first root, but promote only after both required inventories close.
      const selected = [...union.values()].filter((r) => inScope(r, scope));
      const observations = selected
        .filter((r) => r.title && r.date)
        .map((r) => normalize(r, [r.evidence, ...proofs], timestamp));
      if (new Set(observations.map((o) => o.identity.occurrenceKey)).size !== observations.length)
        fail('duplicate-performance-identity');
      candidates = observations;
      complete = roots.size === 2;
      if (complete)
        for (const row of union.values()) {
          if (!row.date || !inScope(row, scope)) continue;
          if (row.changes.some((c) => c.to !== row.date)) fail('current-replacement-date-conflict');
          if (row.meaning?.startsWith('rescheduled:')) {
            const target = row.meaning.slice('rescheduled:'.length);
            if (scope.kind !== 'all-published' && scope.to !== null && target > scope.to) continue;
            const matches = [...union.values()].filter(
              (x) => x.title === row.title && x.date === target,
            );
            if (
              matches.length !== 1 ||
              !matches[0]!.history.some(
                (n) => literalDate(n.match(/\d{2}\.\d{2}\.\d{4}/)![0]) === row.date,
              )
            )
              fail('reschedule-pair-incomplete');
          }
          for (const note of row.history) {
            const prior = literalDate(note.match(/\d{2}\.\d{2}\.\d{4}/)![0]);
            if (prior >= row.date) fail('invalid-history-order');
            if (scope.kind === 'all-published' || scope.from === null || prior >= scope.from) {
              const old = [...union.values()].filter(
                (x) =>
                  x.title === row.title &&
                  x.date === prior &&
                  x.meaning === 'rescheduled:' + row.date,
              );
              if (old.length !== 1) fail('in-scope-history-pair-incomplete');
            }
          }
        }
      const drops = complete
        ? selected
            .filter((r) => !r.title || !r.date)
            .flatMap((r) => {
              const notices = new Map<string, EvidenceRef[]>();
              for (const root of roots.values()) {
                const claim = root.find((row) => row.calendar === r.calendar);
                if (!claim) continue;
                const literals = [
                  ...claim.history,
                  ...claim.changes.map((change) => change.text),
                  claim.relocation?.text,
                  claim.meaning?.startsWith('rescheduled:') ? claim.badge : null,
                ];
                for (const n of claim.unknownBadges)
                  notices.set(n.text, [...(notices.get(n.text) ?? []), ...n.evidence]);
                for (const text of new Set(literals))
                  if (text) notices.set(text, [...(notices.get(text) ?? []), claim.evidence]);
              }
              return [
                droppedRow(!r.title ? 'missing-title' : 'missing-date', r.evidence, r.listingIndex),
                ...[...notices].map(([message, evidence]) => ({
                  code: 'dropped-row-status-notice',
                  message,
                  evidence,
                })),
              ];
            })
        : [];
      const warnings = complete
        ? selected.flatMap((r) =>
            r.id.startsWith('fallback:')
              ? [
                  ...r.warnings,
                  {
                    code: 'programme-url-fallback',
                    message: 'No own event anchor; using the official programme',
                    evidence: [r.evidence],
                  },
                ]
              : r.warnings,
          )
        : [];
      return {
        observations: complete ? candidates : [],
        links: page.url === DE ? [{ url: EN, kind: 'page' }] : [],
        termination: complete ? 'source-end' : null,
        emptyEvidence: complete && !selected.length,
        hydrationMatched: true,
        scopeProven: complete,
        locationIds: complete ? [LOCATION] : [],
        evidenceLocator: evidence.locator,
        warnings: [...warnings, ...drops],
      };
    },
  };
}
export async function collectColumbiahalleSource(
  request: { runId: RunId; scope: CollectionScope },
  source: SourceDefinition,
  services: ColumbiahalleServices,
  limits: { maxRequests?: number; maxDurationMs?: number } = {},
): Promise<SourceOutcome> {
  const startedAt = services.clock(),
    parser = createColumbiahalleParser(
      source,
      request.runId,
      services.referenceTime ?? startedAt,
      request.scope,
    ),
    diagnostics: SourceOutcome['diagnostics'] = [],
    previous = services.previousSources?.get(SOURCE);
  const outcome = await crawlSource(
    {
      ...request,
      source: { ...source, ...limits },
      fixture: {
        adapterVersion: VERSION,
        passed: true,
        reference: 'columbiahalle-audit/manifest.json + columbiahalle-adapter.test.ts',
      },
      ...(previous ? { previous } : {}),
    },
    {
      now: () => Date.parse(services.clock()),
      transport: bindSourceTransport(services.transport, {
        signal: services.signal,
        representation: 'html',
      }),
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
                locator: 'rejected-programme-fields',
                excerpt: null,
              },
            ],
          });
          throw error;
        }
      },
    },
  );
  outcome.diagnostics.push(...diagnostics);
  if (!parser.closure()) {
    outcome.scopeComplete = false;
    outcome.scopeEvidence = [];
    if (outcome.status !== 'failed') outcome.status = 'partial';
    for (const p of outcome.partitions) p.complete = false;
    outcome.diagnostics.push({
      code: 'language-programme-closure-incomplete',
      message: 'Both required language inventories must close',
      evidence: [],
    });
  }
  if (outcome.status !== 'success' && parser.candidates.length) {
    outcome.observations = parser.candidates;
    for (const p of outcome.partitions) p.recordCount = parser.candidates.length;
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
export const columbiahalleAdapter: ProviderAdapter<ColumbiahalleServices> = {
  definition: columbiahalleRegistry.providers[0]!,
  async collect(request, services) {
    const source = await collectColumbiahalleSource(
      request,
      columbiahalleRegistry.sources[0]!,
      services,
    );
    return providerStageSync(
      services.telemetry,
      'validation',
      () =>
        gateLegacyProviders({
          registry: columbiahalleRegistry,
          ...request,
          startedAt: source.startedAt,
          finishedAt: services.clock(),
          sources: [source],
        })[0]!,
    );
  },
};
