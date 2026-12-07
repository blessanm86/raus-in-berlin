import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  SourceIdSchema,
  RunIdSchema,
  OccurrenceIdSchema,
  LocationIdSchema,
  type EventFacts,
} from '@raus-in-berlin/events';
import { factsWithoutNoticeEvidence } from '../src/events/facts-projection.js';

const facts: EventFacts = {
  kind: 'notice',
  title: 'Source title',
  description: null,
  schedule: { show: null, doors: null, end: null, rawDateText: null },
  locationIds: [],
  lifecycle: 'unknown',
  availability: 'unknown',
  sourceLabels: [],
  notices: [
    {
      kind: 'other',
      text: 'Source note',
      priorSchedule: null,
      priorLocationIds: [],
      replacementOccurrenceId: null,
      evidence: [
        {
          sourceId: SourceIdSchema.parse('source:controlled'),
          runId: RunIdSchema.parse('run:first'),
          url: 'https://example.test/event',
          captureHash: 'a'.repeat(64),
          locator: 'notice',
          excerpt: null,
        },
      ],
    },
  ],
};
const expected =
  '{"kind":"notice","title":"Source title","description":null,"schedule":{"show":null,"doors":null,"end":null,"rawDateText":null},"locationIds":[],"lifecycle":"unknown","availability":"unknown","sourceLabels":[],"notices":[{"kind":"other","text":"Source note","priorSchedule":null,"priorLocationIds":[],"replacementOccurrenceId":null}]}';
const fingerprint = (value: EventFacts) =>
  createHash('sha256')
    .update(JSON.stringify(factsWithoutNoticeEvidence(value)))
    .digest('hex');

describe('provenance-free facts projection', () => {
  it('preserves the serialized facts and leaves source evidence intact', () => {
    const before = JSON.stringify(facts);
    expect(JSON.stringify(factsWithoutNoticeEvidence(facts))).toBe(expected);
    expect(JSON.stringify(facts)).toBe(before);
  });
  it('ignores only notice provenance while retaining semantic text/identity/schedule context', () => {
    const next = structuredClone(facts);
    Object.assign(next.notices[0]!.evidence[0]!, {
      runId: 'run:second',
      captureHash: 'b'.repeat(64),
      locator: 'new locator',
      excerpt: 'new capture',
    });
    expect(fingerprint(next)).toBe(fingerprint(facts));
    for (const change of [
      (value: EventFacts) => {
        value.notices[0]!.text = 'Changed notice';
      },
      (value: EventFacts) => {
        value.notices[0]!.replacementOccurrenceId = OccurrenceIdSchema.parse('event:replacement');
      },
      (value: EventFacts) => {
        value.notices[0]!.priorLocationIds = [LocationIdSchema.parse('location:previous')];
      },
      (value: EventFacts) => {
        value.title = 'Changed title';
      },
    ]) {
      const changed = structuredClone(facts);
      change(changed);
      expect(fingerprint(changed)).not.toBe(fingerprint(facts));
    }
  });
});
