// Explicit offline normalization evidence only. Never calls a venue, model, or generated parser.
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { RunIdSchema } from '../packages/events/dist/index.js';
import { decode, occurrence } from '../apps/event-collector/dist/venues/kesselhaus/state.js';
import { normalize } from '../apps/event-collector/dist/venues/kesselhaus/normalize.js';
import { createCalendarParser } from '../apps/event-collector/dist/venues/kesselhaus/adapter.js';
import { SOURCE } from '../apps/event-collector/dist/venues/kesselhaus/definition.js';
const [root, output] = process.argv.slice(2);
if (!root || !output || process.argv.length !== 4)
  throw Error('Usage: node scripts/replay-kesselhaus.mjs <retained-audit-root> <new-output.json>');
const fixture = new URL(
  '../apps/event-collector/tests/fixtures/kesselhaus-audit/manifest.json',
  import.meta.url,
);
const manifest = JSON.parse(await readFile(fixture, 'utf8'));
const runId = RunIdSchema.parse('run:kesselhaus-official-detail-replay');
const records = [],
  captures = [],
  months = [];
const parser = createCalendarParser({ runId, timestamp: manifest.responses.calendar.startedAt });
for (const [id, response] of Object.entries(manifest.responses)) {
  if (id !== 'calendar' && !new URL(response.finalUrl).searchParams.has('part')) continue;
  const bytes = await readFile(resolve(root, response.body));
  const sha = createHash('sha256').update(bytes).digest('hex');
  if (bytes.length !== response.bytes || sha !== response.sha256)
    throw Error('Audit capture integrity mismatch');
  const parsed = parser.parse({
    url: response.finalUrl,
    status: response.status,
    contentType: response.contentType,
    body: bytes,
    attempts: 1,
    capture: {
      sha256: sha,
      bodyPath: resolve(root, response.body),
      provenancePath: resolve(root, response.provenance),
    },
  });
  months.push({
    id,
    url: response.finalUrl,
    sha256: sha,
    observations: parsed.observations.length,
    requiredLinks: parsed.links.length,
    termination: parsed.termination,
    scopeProven: parsed.scopeProven,
  });
}

for (const [id, response] of Object.entries(manifest.responses)) {
  if (!id.startsWith('detail-')) continue;
  const bytes = await readFile(resolve(root, response.body));
  const sha = createHash('sha256').update(bytes).digest('hex');
  if (bytes.length !== response.bytes || sha !== response.sha256)
    throw Error('Audit capture integrity mismatch');
  const { state } = decode(bytes.toString('utf8'));
  const nativeId = new URL(response.finalUrl).pathname.split('/').at(-1);
  const row = occurrence(state, nativeId, true);
  if (!row) throw Error('Required official detail hydration missing');
  const evidence = [
    {
      sourceId: SOURCE,
      runId,
      url: response.finalUrl,
      captureHash: sha,
      locator: `native-detail:${nativeId}`,
      excerpt: null,
    },
  ];
  records.push(normalize(row, evidence, manifest.responses.calendar.startedAt));
  captures.push({ id, sha256: sha, bytes: bytes.length });
}
await writeFile(
  resolve(output),
  JSON.stringify(
    {
      schemaVersion: 1,
      kind: 'official-detail-normalization-replay',
      completeProgramme: false,
      sourceHealthClaim: false,
      capturedAt: manifest.responses.calendar.startedAt,
      records,
      captures,
      months,
    },
    null,
    2,
  ) + '\n',
  { flag: 'wx' },
);
console.log(
  JSON.stringify({
    officialDetailRecords: records.length,
    officialCalendarResponses: months.length,
    completeProgramme: false,
    output: resolve(output),
  }),
);
