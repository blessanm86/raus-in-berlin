import type { SourceOccurrence } from '@raus-in-berlin/events';

/** Omit capture provenance from semantic fingerprints without changing serialization order or other facts. */
export function factsWithoutNoticeEvidence(facts: SourceOccurrence['facts']) {
  return { ...facts, notices: facts.notices.map(({ evidence, ...notice }) => notice) };
}
