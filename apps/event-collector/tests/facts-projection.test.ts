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
import { semanticFacts as badehaus } from '../src/venues/badehaus/normalize.js';
import { semanticFacts as cassiopeia } from '../src/venues/cassiopeia/normalize.js';
import { semanticFacts as pfefferberg } from '../src/venues/pfefferberg-theater/normalize.js';
import { semanticFacts as tempodrom } from '../src/venues/tempodrom/normalize.js';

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
  it.each([
    ['shared', factsWithoutNoticeEvidence],
    ['Badehaus', badehaus],
    ['Cassiopeia', cassiopeia],
    ['Pfefferberg', pfefferberg],
    ['Tempodrom', tempodrom],
  ] as const)(
    '%s preserves literal serialization shape/order and leaves source evidence intact',
    (_name, project) => {
      const before = JSON.stringify(facts),
        result = project(facts);
      expect(JSON.stringify(result)).toBe(expected);
      expect(JSON.stringify(facts)).toBe(before);
      expect(result).not.toBe(facts);
      expect(result.notices).not.toBe(facts.notices);
      expect(result.notices[0]).not.toBe(facts.notices[0]);
      expect(result.notices[0]).not.toHaveProperty('evidence');
      expect(facts.notices[0]!.evidence[0]!.runId).toBe('run:first');
    },
  );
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
