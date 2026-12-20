import assert from 'node:assert/strict';
import { stat, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { canonical, digest } from './admission.mjs';

export async function records(path) {
  const { size } = await stat(path);
  assert(size > 0 && size <= 64 * 1024 * 1024, 'Missing or oversized engine replay output');
  const bytes = await readFile(path, 'utf8');
  assert(bytes.endsWith('\n'), 'Incomplete engine replay output');
  return bytes
    .slice(0, -1)
    .split('\n')
    .map((line) => JSON.parse(line));
}

export function replayMemberHash(member, capture) {
  const graphs = capture.filter((row) => member.sourceIds.includes(row.config?.source?.id));
  const providers = capture.filter((row) => row.provider?.providerId === member.providerId);
  assert(
    member.sourceIds.length &&
      member.sourceIds.every((id) => graphs.some(({ config }) => config.source.id === id)) &&
      providers.length &&
      providers.every(({ provider }) =>
        provider.sources.some((source) => member.sourceIds.includes(source.sourceId)),
      ),
    `Missing installed replay output: ${member.slug}`,
  );
  return digest(canonical([...graphs, ...providers].map(canonical).sort()));
}

export function compareEngineReplays(members, incumbent, successor) {
  assert(members.length, 'Missing engine requalification members');
  for (const member of members) {
    const before = replayMemberHash(member, incumbent);
    const after = replayMemberHash(member, successor);
    assert(before === after, `Installed replay output differs: ${member.slug}`);
    assert(
      before === member.outputHash,
      `Installed replay output does not match reviewed evidence: ${member.slug}`,
    );
  }
}

export async function registry(root) {
  const { defaultRegistry } = await import(
    pathToFileURL(resolve(root, 'apps/event-collector/dist/cli/config.js')).href
  );
  return canonical(await defaultRegistry());
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [incumbentRegistry, successorRoot, incumbentCapture, successorCapture, plan] =
    process.argv.slice(2);
  const [incumbent, successor, oldRegistry, newRegistry] = await Promise.all([
    records(incumbentCapture),
    records(successorCapture),
    readFile(incumbentRegistry, 'utf8'),
    registry(successorRoot),
  ]);
  const members = JSON.parse(plan);
  compareEngineReplays(members, incumbent, successor);
  assert(oldRegistry === newRegistry, 'Effective default registry differs');
  console.log(
    `Matched installed replay and registry output for ${members.length} engine successors`,
  );
}
