import { test } from 'node:test';
import assert from 'node:assert/strict';
import { displayEventTitle } from '../src/lib/display-title.ts';
test('shouty source titles become readable title case', () => {
  assert.equal(displayEventTitle('MARTIN LUKE BROWN'), 'Martin Luke Brown');
  assert.equal(displayEventTitle('HIP HOP LEBT'), 'Hip Hop Lebt');
  assert.equal(displayEventTitle('DIE MÜSSIGGANGSTER'), 'Die Müssiggangster');
});
test('explicit acronyms and artist exceptions survive normalization', () => {
  assert.equal(displayEventTitle('DIE NSU-MONOLOGE'), 'Die NSU-Monologe');
  assert.equal(displayEventTitle('LSD + FIVA + AC/DC'), 'LSD + FIVA + AC/DC');
  assert.equal(displayEventTitle('DIY WORKSHOP WITH DJ + MC'), 'DIY Workshop With DJ + MC');
});
test('mixed and intentionally lowercase names remain exactly published', () => {
  for (const title of [
    'Violent Vira',
    'Nina FIVA Sonnenberg',
    'iLe',
    'beabadoobee',
    'TOP90s * KONFETTI & GLITZER SPECIAL *',
  ])
    assert.equal(displayEventTitle(title), title);
});
test('apostrophes, accents, dotted names, numbers and punctuation remain intact', () => {
  assert.equal(displayEventTitle("I CAN'T STOP DANCING"), "I Can't Stop Dancing");
  assert.equal(
    displayEventTitle('10 JAHRE KOMPÓT – C.O.F.F.I.N.'),
    '10 Jahre Kompót – C.O.F.F.I.N.',
  );
  assert.equal(displayEventTitle('2026 / 11'), '2026 / 11');
});
