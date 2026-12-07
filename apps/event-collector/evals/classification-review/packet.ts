import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SONNET_CONTRACT_DIGEST } from '../../dist/events/classification/sonnet.js';
import { stableJson } from '../../dist/storage/master.js';
import { digest } from './hash.ts';
import {
  PacketManifestSchema,
  ReferencesSchema,
  SelectionSchema,
  type References,
} from './contracts.ts';
import { PACKET_MANIFEST_HASH } from './seal.ts';
export interface FrozenPacket {
  manifestText: string;
  referenceText: string;
  selectionText: string;
  templateText: string;
  markdown: string;
}
/** The seal prevents replacing the official required sample with an arbitrary reduced selection. */
export function verifyFrozenPacket(input: FrozenPacket) {
  if (digest(input.manifestText) !== PACKET_MANIFEST_HASH)
    throw new Error('Frozen packet manifest seal mismatch; use a reviewed new version');
  const manifest = PacketManifestSchema.parse(JSON.parse(input.manifestText));
  if (manifest.versions.contractDigest !== SONNET_CONTRACT_DIGEST)
    throw new Error('Current model contract differs from frozen review packet');
  for (const [text, expected] of [
    [input.referenceText, manifest.referencesHash],
    [input.selectionText, manifest.selectionHash],
    [input.templateText, manifest.templateHash],
    [input.markdown, manifest.markdownHash],
  ])
    if (digest(text!) !== expected) throw new Error('Frozen packet file hash mismatch');
  const references = ReferencesSchema.parse(JSON.parse(input.referenceText)),
    selection = SelectionSchema.parse(JSON.parse(input.selectionText));
  if (
    references.contractDigest !== SONNET_CONTRACT_DIGEST ||
    references.archiveDatasetHash !== manifest.archiveDatasetHash ||
    references.records.length !== manifest.counts.records ||
    selection.cases.length !== manifest.counts.selected ||
    selection.cases.some((c) => !references.records.some((r) => r.id === c.id))
  )
    throw new Error('Frozen packet references/selection mismatch');
  if (references.revision !== 1 || references.records.some((r) => r.review !== null))
    throw new Error('Frozen packet must remain unreviewed genesis');
  return { manifest, references, selection };
}
/** Reads the packet only. Use loadFrozenPacket for operator review with original evidence. */
export async function readFrozenPacket(
  directory = new URL('./v1/', import.meta.url),
): Promise<FrozenPacket> {
  const read = (name: string) => readFile(new URL(name, directory), 'utf8');
  const [manifestText, referenceText, selectionText, templateText, markdown] = await Promise.all(
    [
      'manifest.json',
      'references.json',
      'selection.json',
      'review-template.json',
      'review-packet.md',
    ].map(read),
  );
  return {
    manifestText: manifestText!,
    referenceText: referenceText!,
    selectionText: selectionText!,
    templateText: templateText!,
    markdown: markdown!,
  };
}
export async function loadFrozenPacket(
  directory?: URL,
  repo = new URL('../../../../', import.meta.url),
): Promise<FrozenPacket> {
  const packet = await readFrozenPacket(directory);
  const verified = verifyFrozenPacket(packet);
  // Recheck original evidence bytes; no network or imports of archived/generated executable code.
  for (const file of verified.manifest.files) {
    const bytes = await readFile(new URL(file.path, repo));
    if (bytes.byteLength !== file.bytes || digest(bytes) !== file.sha256)
      throw new Error(`Archived evidence hash mismatch: ${file.path}`);
  }
  return packet;
}
export function verifyDerivative(base: References, frozen: References) {
  if (
    base.archiveDatasetHash !== frozen.archiveDatasetHash ||
    base.contractDigest !== SONNET_CONTRACT_DIGEST ||
    base.records.length !== frozen.records.length
  )
    throw new Error('Derivative must preserve frozen archive and current contract');
  for (const record of base.records) {
    const original = frozen.records.find((r) => r.id === record.id);
    if (!original || stableJson({ ...record, review: null }) !== stableJson(original))
      throw new Error('Derivative cannot alter inputs/proposals/groups/splits/source evidence');
  }
}
