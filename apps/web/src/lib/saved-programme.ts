import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PublicSnapshotSchema } from '@raus-in-berlin/events';
import { exampleProgramme } from '../data/example-programme';
import { snapshotToCatalogue } from './public-events';
import { eventDay, programmeBatchEnd, PROGRAMME_BATCH_SIZE } from './programme-batches';
import { filterRow, type ProgrammeData } from './programme-delivery';

// The homepage, static JSON and the no-JS route share one frozen build projection.
export const renderedAt = new Date().toISOString();
export const publicSnapshot = PublicSnapshotSchema.parse(
  process.env.PUBLIC_SNAPSHOT_DIR
    ? JSON.parse(readFileSync(join(process.env.PUBLIC_SNAPSHOT_DIR, 'events.public.json'), 'utf8'))
    : exampleProgramme(renderedAt),
);
export const catalogue = snapshotToCatalogue(publicSnapshot, renderedAt);
export const programme: ProgrammeData = { initial: [], index: [] };
export const chunks = new Map<string, string>();
function addProgrammeFile(data: unknown) {
  const json = JSON.stringify(data);
  const hash = createHash('sha256').update(json).digest('hex').slice(0, 16);
  chunks.set(hash, json);
  return `/programme/${hash}.json`;
}
for (let start = 0; start < catalogue.events.length;) {
  const end = programmeBatchEnd(catalogue.events, start + PROGRAMME_BATCH_SIZE, eventDay);
  const events = catalogue.events.slice(start, end);
  if (start === 0) programme.initial = events;
  programme.index.push([start === 0 ? null : addProgrammeFile(events), events.map(filterRow)]);
  start = end;
}
export const indexPath = addProgrammeFile(programme.index);
