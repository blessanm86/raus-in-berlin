import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { RunIdSchema, type EvidenceRef } from '@raus-in-berlin/events';
import { occurrence, type State } from '../src/venues/kesselhaus/state.js';
import { normalize } from '../src/venues/kesselhaus/normalize.js';
import { SOURCE, VERSION, location } from '../src/venues/kesselhaus/definition.js';
const bytes = readFileSync(new URL('./fixtures/kesselhaus-date-change/moe.json', import.meta.url));
const f = JSON.parse(bytes.toString()) as {
  id: string;
  prefix: string;
  state: State;
  source: { url: string; sha256: string; capturedAt: string };
  expected: { notice: string; nativeStart: string; title: string };
};
const manifest = JSON.parse(
  readFileSync(new URL('./fixtures/kesselhaus-date-change/manifest.json', import.meta.url), 'utf8'),
) as { fixture: { sha256: string; bytes: number } };
const evidence: EvidenceRef = {
  sourceId: SOURCE,
  runId: RunIdSchema.parse('run:kesselhaus-date-change'),
  url: f.source.url,
  captureHash: f.source.sha256,
  locator: 'native-current-detail; projected source fields',
  excerpt: null,
};
function input(text?: string) {
  const row = occurrence(structuredClone(f.state), f.id, true)!;
  if (text !== undefined) row.body = { content: { type: 'text', data: { desc: text } } };
  return row;
}
const output = (text?: string) => normalize(input(text), [evidence], f.source.capturedAt);
it('preserves the exact original moé native ID/schedule/Maschinenhaus while retaining only the opening date-change sentence as notice', () => {
  const row = output();
  expect(VERSION).toBe('kesselhaus-angular-calendar-v5');
  expect(row.identity.nativePerformanceId).toBe(f.id);
  expect(row.facts.title).toBe(f.expected.title);
  expect(row.facts.kind).toBe('notice');
  expect(row.facts.lifecycle).toBe('rescheduled');
  expect(row.facts.locationIds).toEqual([location('maschinenhaus')]);
  expect(row.facts.schedule.show!.instant).toBe(f.expected.nativeStart);
  expect(row.facts.notices[0]).toMatchObject({
    kind: 'reschedule',
    text: f.expected.notice,
    priorSchedule: { show: { instant: f.expected.nativeStart } },
    priorLocationIds: [location('maschinenhaus')],
    replacementOccurrenceId: null,
  });
  expect(row.facts.description).toContain('Schwarze');
  expect(row.facts.notices[0]!.text).not.toContain('Schwarze');
  expect(
    row.evidence.some(
      (e) => e.captureHash === f.source.sha256 && e.locator.includes('native-body:de'),
    ),
  ).toBe(true);
});
it.each([
  'Die Show wird vom 03.12.2026 auf den 18.03.2027 verschoben.',
  'Die Show wird vom 03.12.26 auf den 29.02.28 verschoben.',
])(
  'recognizes a controlled valid explicit opening without inventing target schedule: %s',
  (text) => {
    const row = output(text);
    expect(row.facts.lifecycle).toBe('rescheduled');
    expect(row.facts.schedule.show!.instant).toBe(f.expected.nativeStart);
    expect(row.facts.notices[0]!.text).toBe(text);
  },
);
it.each([
  'Die Show wird vom 03.12.26 auf den 29.02.27 verschoben.',
  'Die Show wird vom 03.12.26 auf den 31.04.27 verschoben.',
  'Die Show wird vom 04.12.26 auf den 18.03.27 verschoben.',
  'Die Show wird vom 03.12.26 auf den 03.12.2026 verschoben.',
  'Die Show wird vom 03.12.26 auf den 18.03.27 oder 19.03.27 verschoben.',
  'Die Show wird vom 03.12.26 auf den 18.03.27 verschoben!',
  'Die Show wird vom 03.12.26 auf den 18.03.27 verschoben. Die Show wird vom 03.12.26 auf den 19.03.27 verschoben.',
  'Die Show wurde auf einer früheren Tour verschoben.',
  'In seiner Biografie heißt es: Die Show wird vom 03.12.26 auf den 18.03.27 verschoben.',
])('keeps malformed, ambiguous or biographical date evidence closed: %s', (text) => {
  const row = output(text);
  expect(row.facts.lifecycle).toBe('unknown');
  expect(row.facts.locationIds).toEqual([]);
  expect(row.facts.description).toContain(text);
  expect(row.facts.notices.every((n) => n.kind !== 'reschedule')).toBe(true);
});
it('requires the native relocation flag and a first-block source opening', () => {
  const row = input(f.expected.notice);
  row.base.notes = [];
  expect(normalize(row, [evidence], f.source.capturedAt).facts.lifecycle).toBe('scheduled');
  const later = input();
  later.body = {
    content: [
      { type: 'text', data: { desc: 'Biographical introduction' } },
      { type: 'text', data: { desc: f.expected.notice } },
    ],
  };
  expect(normalize(later, [evidence], f.source.capturedAt).facts.lifecycle).toBe('unknown');
});
it('preserves actual venue relocation and refuses combining a date-only opening with separate venue change evidence', () => {
  const row = input('Die Veranstaltung wird ins Huxleys verlegt.');
  expect(normalize(row, [evidence], f.source.capturedAt).facts.locationIds).toEqual([
    location('huxleys'),
  ]);
  const mixed = input(f.expected.notice);
  mixed.localized.subtitle = 'Verlegt ins Huxleys';
  const result = normalize(mixed, [evidence], f.source.capturedAt);
  expect(result.facts.lifecycle).toBe('unknown');
  expect(result.facts.locationIds).toEqual([location('huxleys')]);
  expect(result.facts.notices[0]!.kind).toBe('relocation');
});
it('keeps cancellation/sold-out precedence independent from the reviewed date grammar', () => {
  const row = input(f.expected.notice);
  row.base.notes = [
    '/categories//event-notes//subs//cancelled',
    '/categories//event-notes//subs//relocated',
    '/categories//event-notes//subs//sold-out',
  ];
  const result = normalize(row, [evidence], f.source.capturedAt);
  expect(result.facts.lifecycle).toBe('cancelled');
  expect(result.facts.availability).toBe('sold_out');
  expect(result.facts.locationIds).toEqual([location('maschinenhaus')]);
});
it('retains a fixed local fixture hash for the original field projection', () => {
  expect(bytes.length).toBe(manifest.fixture.bytes);
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(manifest.fixture.sha256);
});
