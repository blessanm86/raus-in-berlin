import {
  ProviderResultSchema,
  type Diagnostic,
  type SourceOccurrence,
  type SourceOutcome,
} from '@raus-in-berlin/events';
import { gateProviders } from '../sources/gate-providers.js';

export { droppedRow, type RowDropReason } from '../sources/field-diagnostics.js';

export function eventRowCounts(sources: readonly SourceOutcome[]) {
  const accepted = sources.reduce((count, source) => count + source.observations.length, 0);
  const dropped = sources.flatMap((source) =>
    source.diagnostics.filter((diagnostic) => diagnostic.code.startsWith('row-dropped-')),
  );
  return { accepted, listed: accepted + dropped.length, dropped };
}

export function optionalFieldLoss(before: SourceOccurrence, after: SourceOccurrence): Diagnostic[] {
  const a = before.facts;
  const b = after.facts;
  const fields = [
    a.lifecycle !== 'unknown' && b.lifecycle === 'unknown' && 'lifecycle',
    a.availability !== 'unknown' && b.availability === 'unknown' && 'availability',
    a.description !== null && b.description === null && 'description',
    a.schedule.show?.localTime != null && b.schedule.show?.localTime == null && 'show time',
    a.schedule.doors !== null && b.schedule.doors === null && 'doors',
    a.schedule.end !== null && b.schedule.end === null && 'end',
    before.ticketUrls.length > 0 && after.ticketUrls.length === 0 && 'tickets',
    a.sourceLabels.length > 0 && b.sourceLabels.length === 0 && 'labels',
  ].filter(Boolean);
  return fields.length
    ? [
        {
          code: 'optional-field-loss',
          message: `Previously known fields: ${fields.join(', ')}`,
          evidence: after.evidence,
        },
      ]
    : [];
}

/** Add the row limit to the legacy provider gate without changing the installed runtime. */
export function gateLegacyProviders(input: Parameters<typeof gateProviders>[0]) {
  return gateProviders(input).map((result) => {
    const { listed, dropped } = eventRowCounts(result.sources);
    if (dropped.length <= 5 && dropped.length * 5 <= listed) return result;
    return ProviderResultSchema.parse({
      ...result,
      disposition: result.disposition === 'blocked' ? 'blocked' : 'quarantined',
      health: result.disposition === 'blocked' ? 'blocked' : 'degraded',
      acceptedPartitions: [],
      reasons: [
        ...result.reasons,
        {
          code: 'row-drop-limit-exceeded',
          message: 'Too many listed rows failed required event fields',
          evidence: [], // Each row diagnostic retains its individual capture locator.
        },
      ],
    });
  });
}
