import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import {
  EventTypeSchema,
  MusicGenreSchema,
  TAXONOMY_VERSION,
  EVENT_TYPES,
  MUSIC_GENRES,
} from '@raus-in-berlin/events';
import { stableJson } from '../../dist/storage/master.js';
import {
  SONNET_CONTRACT_DIGEST,
  SONNET_CLASSIFICATION_VERSION,
} from '../../dist/events/classification/sonnet.js';
import {
  RULES_VERSION,
  RULES_DIGEST,
  INPUT_VERSION,
} from '../../dist/events/classification/cache.js';
import { digest } from './hash.ts';
import {
  ReferencesSchema,
  SelectionSchema,
  PacketManifestSchema,
  heads,
  type References,
  type Decision,
} from './contracts.ts';
const PREFIX = 'agent-research/benchmark/classification/';
const archiveRecord = z.object({
  id: z.string(),
  group_id: z.string(),
  split: z.enum(['development', 'test']),
  language: z.enum(['de', 'en', 'und']),
  source_url: z.string(),
  source_file: z.string(),
  source_sha256: z.string(),
  title: z.string(),
  source_labels: z.array(z.string()),
  description: z.string(),
  gold: z.object({
    event_types: z.array(EventTypeSchema),
    music_genres: z.array(MusicGenreSchema),
  }),
  evidence: z.object({
    event_types: z.record(z.string(), z.string()),
    music_genres: z.record(z.string(), z.string()),
  }),
  input_mode: z.enum(['source_metadata', 'description_only_ablation', 'description_only']),
});
const archiveDataset = z.object({ records: z.array(archiveRecord) });
const answer = z.object({
  probabilities: z.object({ yes: z.number(), no: z.number(), unknown: z.number() }),
});
const resultSchema = z.object({
  status: z.enum(['completed', 'failed']),
  answers: z.record(z.string(), answer).optional(),
});
interface Issue {
  id: string;
  kind: 'legacy-primary-mismatch' | 'protocol-failure';
  model: string;
  split: string;
  head: string | null;
  trial: number;
  predicted: string[];
  extra: string[];
  missing: string[];
  artifact: string;
}
const boundaries = [
  {
    id: 'humour-vs-stage',
    question:
      'Does the supplied text advertise comedy, humorous theatre/improv, or both? A stage alone never adds theatre.',
    ids: ['heimathafen-29997', 'heimathafen-30235', 'kesselhaus-46', 'heimathafen-30152'],
  },
  {
    id: 'subject-reputation-band-name',
    question:
      'Is a style actually performed here, or merely a book subject, artist reputation, instrument, comparison or band name?',
    ids: [
      'heimathafen-30756',
      'heimathafen-29675',
      'schokoladen-8004',
      'heimathafen-29294',
      'schokoladen-7971',
      'heimathafen-30834',
    ],
  },
  {
    id: 'advertised-mixed-programme',
    question:
      'Which acts are explicitly advertised in this event? Preserve mixed types only for actual mixed programmes.',
    ids: ['heimathafen-31151', 'cassiopeia-0', 'schokoladen-8038'],
  },
  {
    id: 'party-and-other',
    question:
      'Do sparse party labels establish DJs/dancing? Is this an established other event, a specific type, or insufficient evidence?',
    ids: ['cassiopeia-3', 'cassiopeia-2', 'kesselhaus-78', 'heimathafen-30037'],
  },
  {
    id: 'operational-compounds',
    question:
      'Apply broad operational mappings explicitly: indie+rock/pop, post-punk without automatic rock, metalcore dual tags, ambient/new-wave boundaries. Do not invent a genre from generic music/instruments.',
    ids: [
      'heimathafen-31375',
      'schokoladen-8016',
      'schokoladen-8037',
      'cassiopeia-5',
      'cassiopeia-7',
      'heimathafen-31301',
    ],
  },
] as const;
export async function prepareReview(repo: string) {
  const files = new Map<string, { path: string; sha256: string; bytes: number }>();
  const bytes = async (path: string) => {
    const value = await readFile(join(repo, path));
    files.set(path, { path, sha256: digest(value), bytes: value.byteLength });
    return value;
  };
  const json = async (path: string): Promise<unknown> => JSON.parse((await bytes(path)).toString());
  const archiveBytes = await bytes(`${PREFIX}dataset.json`),
    archiveHash = digest(archiveBytes);
  const frozen = z
    .object({ dataset_sha256: z.string() })
    .parse(await json(`${PREFIX}manifest.json`));
  if (frozen.dataset_sha256 !== archiveHash)
    throw new Error('Archived dataset hash changed; never silently rewrite frozen pilot gold');
  const records = archiveDataset.parse(JSON.parse(archiveBytes.toString())).records;
  const refRecords: References['records'] = [];
  for (const r of records) {
    const source = await bytes(`agent-research/${r.source_file}`);
    if (digest(source) !== r.source_sha256)
      throw new Error(`Source capture hash mismatch: ${r.id}`);
    const input = { title: r.title, description: r.description, sourceLabels: r.source_labels };
    const tags = { eventTypes: r.gold.event_types, musicGenres: r.gold.music_genres };
    const evidence: Decision['evidence'] = [];
    for (const [oldHead, newHead] of [
      ['event_types', 'eventTypes'],
      ['music_genres', 'musicGenres'],
    ] as const)
      for (const tag of r.gold[oldHead])
        evidence.push({
          head: newHead,
          tag,
          excerpt: r.evidence[oldHead][tag]!.normalize('NFC').replace(/\s+/g, ' ').trim(),
        });
    refRecords.push({
      id: r.id,
      groupId: r.group_id,
      split: r.split === 'development' ? 'legacy-development' : 'legacy-test-exposed',
      freshHeldOutEligible: false,
      language: r.language,
      inputMode: r.input_mode,
      input,
      inputHash: digest(stableJson(input)),
      source: {
        path: `agent-research/${r.source_file}`,
        sha256: r.source_sha256,
        url: r.source_url,
      },
      proposed: { tags, evidence, unknownHeads: heads.filter((h) => tags[h].length === 0) },
      review: null,
    });
  }
  const references = ReferencesSchema.parse({
    schemaVersion: 1,
    datasetVersion: 'classification-review-v1',
    revision: 1,
    parentHash: null,
    archiveDatasetHash: archiveHash,
    contractDigest: SONNET_CONTRACT_DIGEST,
    records: refRecords,
  });
  const issues: Issue[] = [];
  const legacyThresholds: Record<string, Record<string, number>> = {};
  for (const model of ['rules', 'jev', 'sonnet']) {
    const scorecard = z
      .object({
        heads: z.object({
          event_types: z.object({ selected_threshold: z.number() }),
          music_genres: z.object({ selected_threshold: z.number() }),
        }),
      })
      .parse(await json(`${PREFIX}results/${model}-scorecard.json`));
    legacyThresholds[model] = {};
    for (const h of ['event_types', 'music_genres'] as const)
      legacyThresholds[model]![h] = scorecard.heads[h].selected_threshold;
    for (const record of records) {
      const artifact = `${PREFIX}results/${model}/${record.id}/trial-1.json`,
        result = resultSchema.parse(await json(artifact));
      for (const [oldHead, labels] of [
        ['event_types', EVENT_TYPES],
        ['music_genres', MUSIC_GENRES],
      ] as const) {
        const threshold = legacyThresholds[model]![oldHead]!;
        const predicted =
          result.status === 'failed'
            ? []
            : labels
                .map((l) => l.id)
                .filter((label) => {
                  const p = result.answers?.[label]?.probabilities;
                  return p && p.yes >= threshold && p.yes > Math.max(p.no, p.unknown);
                });
        const extra = predicted.filter(
            (label) => !(record.gold[oldHead] as string[]).includes(label),
          ),
          missing = record.gold[oldHead].filter((label) => !predicted.includes(label));
        if (extra.length || missing.length)
          issues.push({
            id: record.id,
            kind: 'legacy-primary-mismatch',
            model: model === 'rules' ? 'archived-lexical-rules' : model,
            split: record.split,
            head: oldHead,
            trial: 1,
            predicted,
            extra,
            missing,
            artifact,
          });
      }
    }
  }
  const heldOut = z
    .array(z.object({ id: z.string() }))
    .parse(await json(`${PREFIX}results/held-out-errors.json`));
  const failures = z
    .array(z.object({ id: z.string(), trial: z.number().int() }))
    .parse(await json(`${PREFIX}failure-audit.json`));
  for (const failure of failures) {
    const record = records.find((r) => r.id === failure.id);
    if (!record) throw new Error('Failure refers to unknown archive record');
    const artifact = `${PREFIX}results/sonnet/${failure.id}/trial-${failure.trial}.json`;
    await bytes(artifact);
    issues.push({
      id: failure.id,
      kind: 'protocol-failure',
      model: 'sonnet',
      split: record.split,
      head: null,
      trial: failure.trial,
      predicted: [],
      extra: [],
      missing: [],
      artifact,
    });
  }
  // Historical diagnostic source is hashed for review, never substituted for primary failed output.
  for (const file of [
    'dataset-notes.md',
    'review.md',
    'results.md',
    'protocol.md',
    'results/normalization-audit.json',
  ])
    await bytes(`${PREFIX}${file}`);
  const reasons = new Map<string, Set<string>>();
  const add = (id: string, reason: string) => {
    if (!records.some((r) => r.id === id)) throw new Error(`Unknown review case: ${id}`);
    const set = reasons.get(id) ?? new Set();
    set.add(reason);
    reasons.set(id, set);
  };
  for (const issue of issues)
    add(issue.id, `${issue.kind}:${issue.model}:${issue.head ?? `trial-${issue.trial}`}`);
  for (const row of heldOut) add(row.id, 'archived-held-out-error');
  for (const boundary of boundaries)
    for (const id of boundary.ids) add(id, `rubric-boundary:${boundary.id}`);
  const strata = new Map<string, typeof records>();
  for (const record of records) {
    const keys = [
      `venue:${record.id.split('-')[0]}`,
      `split:${record.split}`,
      `language:${record.language}`,
      `input-mode:${record.input_mode}`,
      ...record.gold.event_types.map((tag) => `type:${tag}`),
      ...record.gold.music_genres.map((tag) => `genre:${tag}`),
      ...(record.gold.music_genres.length ? [] : ['genre:unknown']),
    ];
    for (const key of keys) strata.set(key, [...(strata.get(key) ?? []), record]);
  }
  const sample = [...strata]
    .sort(([a], [b]) => a.localeCompare(b, 'en'))
    .map(([name, candidates]) => {
      const selected = [...candidates].sort((a, b) =>
        digest(`41:${a.group_id}`).localeCompare(digest(`41:${b.group_id}`), 'en'),
      )[0]!;
      add(selected.id, `stratified-sample:${name}`);
      return { name, selectedId: selected.id };
    });
  const selection = SelectionSchema.parse({
    schemaVersion: 1,
    packetId: 'classification-review-v1',
    seed: 41,
    cases: [...reasons]
      .sort(([a], [b]) => a.localeCompare(b, 'en'))
      .map(([id, values]) => ({ id, reasons: [...values].sort() })),
    strata: sample,
  });
  const referenceHash = digest(stableJson(references)),
    selectionHash = digest(stableJson(selection));
  const template = {
    schemaVersion: 1,
    packetId: 'classification-review-v1',
    baseReferenceHash: referenceHash,
    selectionHash,
    reviewer: null,
    reviewedAt: null,
    decisions: selection.cases.map((c) => ({
      id: c.id,
      decision: 'pending',
      reason: null,
      reference: null,
    })),
  };
  const markdown = renderPacket(references, selection.cases, issues, legacyThresholds);
  const resultFiles: Record<string, string> = {
    'references.json': stableJson(references),
    'selection.json': stableJson(selection),
    'review-template.json': JSON.stringify(template, null, 2) + '\n',
    'review-packet.md': markdown,
  };
  const manifest = PacketManifestSchema.parse({
    schemaVersion: 1,
    packetId: 'classification-review-v1',
    state: 'pending-human-review',
    archivedGoldMutated: false,
    freshHeldOutRecords: 0,
    archiveDatasetHash: archiveHash,
    referencesHash: referenceHash,
    selectionHash,
    templateHash: digest(resultFiles['review-template.json']!),
    markdownHash: digest(markdown),
    versions: {
      taxonomy: TAXONOMY_VERSION,
      rules: RULES_VERSION,
      rulesDigest: RULES_DIGEST,
      input: INPUT_VERSION,
      prompt: SONNET_CLASSIFICATION_VERSION,
      contractDigest: SONNET_CONTRACT_DIGEST,
      model: 'anthropic/claude-sonnet-5.5',
      provider: 'Anthropic',
      reasoning: 'medium',
      settings: null,
      settingsStatus: 'pending-operator-choice',
    },
    counts: {
      records: records.length,
      selected: selection.cases.length,
      stratifiedSample: new Set(sample.map((s) => s.selectedId)).size,
      primaryMismatchRows: issues.filter((i) => i.kind === 'legacy-primary-mismatch').length,
      heldOutErrorRows: heldOut.length,
      protocolFailures: failures.length,
      sources: new Set(records.map((r) => r.source_file)).size,
    },
    files: [...files.values()].sort((a, b) => a.path.localeCompare(b.path, 'en')),
  });
  resultFiles['manifest.json'] = JSON.stringify(manifest, null, 2) + '\n';
  return { files: resultFiles, manifest, references, selection, template, issues };
}
function renderPacket(
  refs: References,
  cases: { id: string; reasons: string[] }[],
  issues: Issue[],
  thresholds: Record<string, Record<string, number>>,
) {
  const lines = [
    '# Human classification spot-check — pending review',
    '',
    'This is a historical review packet, not fresh blind held-out evaluation. All 120 archived inputs/AI proposals and pilot answers were previously exposed. Original production groups and 36 development/84 exposed-test memberships remain unchanged. No human approval, new thresholds, settings approval, paid canary or production model acceptance has been supplied.',
    '',
    `Review ${cases.length} selected productions: all known primary mismatches across development/test, all archived held-out error cases, protocol failures including repeats, explicit ambiguous boundaries and a seed-41 stratified sample. All source captures and pilot result artifacts are hash-bound in manifest.json. Read only the supplied title/labels/description for a label decision; source URL/raw capture is provenance, not permission to add hidden context.`,
    '',
    '## Review procedure',
    '',
    '1. Review the supplied text independently before expanding the old AI proposal/pilot answer. A positive tag needs a normalized literal excerpt from one supplied field. Empty/abstained heads mean insufficient supported evidence, not that the event has no real genre.',
    '2. In review-template.json explicitly supply {"kind":"human","name":"…"} as reviewer and an ISO timestamp. For each selected ID choose confirm/correct/dispute, provide a reason, and supply the complete tags/unknownHeads/evidence reference for confirm or correct. Dispute keeps reference:null and blocks completion.',
    '3. Confirm must exactly retain the proposal, including evidence; correct must explicitly change it. Never edit archived gold or the frozen baseline. Apply via cli.mjs to a fresh versioned derivative with parent hash. Pending rows and disputes remain visible; no acceptance artifact is generated.',
    '4. The new simplified contract has no probability threshold. Separately approve development quality criteria BEFORE any new held-out run, obtain a genuinely unexposed production-group-disjoint set, choose exact settings, and authorize/review a separately budgeted paid canary. None is granted by completing this packet.',
    '',
    '## Boundary questions',
    '',
  ];
  for (const boundary of boundaries) lines.push(`- **${boundary.id}:** ${boundary.question}`);
  lines.push(
    '',
    'Operational rubric: [archived dataset notes](../../../../../agent-research/benchmark/classification/dataset-notes.md). Keep all supported mapped genres; no genre from performer fame, a book subject, band name, biography, comparison, instrumentation, generic music/party/live, decade, acoustic or singer-songwriter alone. Other is exclusive; multiple event types need actual mixed programme evidence. Historical AI-reviewed rubric is not independent human approval.',
    '',
    `Legacy probability thresholds, reproduction only: ${JSON.stringify(thresholds)}. They belong to the old probability-distribution pilot, NEVER the new evidence/abstention contract.`,
    '',
    '## Index',
    '',
  );
  for (const c of cases)
    lines.push(`- [${c.id} — ${refs.records.find((r) => r.id === c.id)!.input.title}](#${c.id})`);
  for (const c of cases) {
    const r = refs.records.find((r) => r.id === c.id)!;
    lines.push(
      '',
      `<a id="${r.id}"></a>`,
      `## ${r.id} — ${r.input.title}`,
      '',
      `Group: \`${r.groupId}\`; **${r.split}**, ${r.language}, ${r.inputMode}. Fresh-held-out eligible: **no**.`,
      '',
      `Selection: ${c.reasons.join('; ')}.`,
      '',
      `Provenance: [official event](${r.source.url}); saved \`${r.source.path}\`, SHA-256 \`${r.source.sha256}\`; normalized input SHA-256 \`${r.inputHash}\`.`,
      '',
      '### Supplied classification input',
      '',
      '```json',
      JSON.stringify(r.input, null, 2),
      '```',
      '',
      '<details>',
      '<summary>Historical AI proposal / pilot errors — expand after your own decision</summary>',
      '',
      'AI source-curated and AI-reviewed only, not human ground truth:',
      '',
      '```json',
      JSON.stringify(r.proposed, null, 2),
      '```',
      '',
    );
    for (const issue of issues.filter((i) => i.id === r.id))
      lines.push(
        `- ${issue.model}, ${issue.kind}, ${issue.split}, trial ${issue.trial}, ${issue.head ?? 'protocol'}: predicted=${JSON.stringify(issue.predicted)}; extra=${JSON.stringify(issue.extra)}; missing=${JSON.stringify(issue.missing)}. Artifact: \`${issue.artifact}\` (hash in manifest).`,
      );
    lines.push(
      '',
      '</details>',
      '',
      '**Human decision:** pending. **Reason/evidence:** pending. Record edits in review-template.json; this packet never assumes agreement.',
    );
  }
  lines.push(
    '',
    '## Limits and remaining gates',
    '',
    'Convenience sample: Heimathafen83, Kesselhaus20, Schokoladen10, Cassiopeia7. Legacy splits36/84; 30 description-only ablations, 10 natural text-led cases; rare labels and English inputs are sparse. Development has no hip-hop positive and only one classical/metal positive. No dedicated unknown-type gold examples exist. Stratification is purposive coverage, not a representative Berlin accuracy estimate. New human adjudications are post-pilot exposed review data, never retroactively unbiased held-out results. Source rollout may retain unresolved classifications; the paid fallback remains default closed.',
    '',
  );
  return lines.join('\n');
}
export async function writePreparedReview(repo: string, directory: string) {
  const prepared = await prepareReview(repo);
  await mkdir(directory);
  for (const [file, content] of Object.entries(prepared.files))
    await writeFile(join(directory, file), content, { flag: 'wx', mode: 0o600 });
  return prepared.manifest;
}
