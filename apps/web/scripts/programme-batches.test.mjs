import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  eventDay,
  programmeBatchEnd,
  PROGRAMME_BATCH_SIZE,
  serializeProgrammeData,
} from '../src/lib/programme-batches.ts';
const rows = (counts) =>
  counts.flatMap((count, index) =>
    Array.from({ length: count }, () => ({
      day: `2026-11-${String(index + 1).padStart(2, '0')}`,
      startsAt: '',
    })),
  );
test('roughly sixty listings are revealed without splitting a date group', () => {
  assert.equal(PROGRAMME_BATCH_SIZE, 60);
  assert.equal(programmeBatchEnd(rows([25, 37, 20]), 60, eventDay), 62);
  assert.equal(programmeBatchEnd(rows([60, 10]), 60, eventDay), 60);
  assert.equal(programmeBatchEnd(rows([90, 10]), 60, eventDay), 90);
});
test('empty, short and reset lists do not carry over the previous reveal limit', () => {
  assert.equal(programmeBatchEnd([], 60, eventDay), 0);
  assert.equal(programmeBatchEnd(rows([18]), 60, eventDay), 18);
  const events = rows([40, 40, 40, 40]);
  assert.equal(programmeBatchEnd(events, 120, eventDay), 120);
  assert.equal(programmeBatchEnd(events, 60, eventDay), 80);
});

test('embedded programme JSON cannot break out of its script element', () => {
  const data = [{ name: '</script><script>alert("example")</script> & <!--', venue: 'Café' }];
  const encoded = serializeProgrammeData(data);
  assert(!encoded.includes('<'));
  assert.deepEqual(JSON.parse(encoded), data);
});
