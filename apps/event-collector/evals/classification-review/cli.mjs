import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writePreparedReview } from './prepare.ts';
import { loadFrozenPacket, verifyFrozenPacket } from './packet.ts';
import { applyHumanReview, writeAdjudication } from './adjudicate.ts';
const repo = fileURLToPath(new URL('../../../../', import.meta.url));
const read = async (path) => JSON.parse(await readFile(path, 'utf8'));
const [command, input, output, fourth, fifth] = process.argv.slice(2);
if (command === 'prepare' && input && !output) {
  const target = resolve(input);
  if (target.includes('/agent-research/')) throw new Error('Never write archive paths');
  const manifest = await writePreparedReview(repo, target);
  console.log(
    JSON.stringify({ packetId: manifest.packetId, counts: manifest.counts, state: manifest.state }),
  );
} else if (
  (command === 'validate' || command === 'adjudicate') &&
  input &&
  (command === 'validate' ? output && !fifth : output && fourth)
) {
  // Explicit reference clock; validation must not invent reviewer identity or a review timestamp.
  const now = command === 'validate' ? output : fourth;
  const baseFile = command === 'validate' ? fourth : fifth;
  const packet = await loadFrozenPacket();
  const result = applyHumanReview(
    baseFile ? await read(resolve(baseFile)) : verifyFrozenPacket(packet).references,
    packet,
    await read(resolve(input)),
    now,
  );
  if (command === 'validate') console.log(JSON.stringify(result.gate));
  else {
    const target = resolve(output);
    if (target.includes('/agent-research/')) throw new Error('Never write archive paths');
    console.log(await writeAdjudication(target, result));
  }
} else
  throw new Error(
    'Usage: cli.mjs prepare NEW_DIRECTORY | validate SUBMISSION NOW_ISO [BASE_REFERENCES] | adjudicate SUBMISSION NEW_PARENT_DIRECTORY NOW_ISO [BASE_REFERENCES]',
  );
