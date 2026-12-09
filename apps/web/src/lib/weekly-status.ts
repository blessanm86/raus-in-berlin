import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  WeeklyStatusHistorySchema,
  weeklyStatusByteLimit,
  weeklyStatusFile,
  type WeeklyStatusHistory,
} from '../../../../packages/events/weekly-status.ts';

// For server-side page builds. Never fetch R2 from the browser.
export const weeklyStatus: WeeklyStatusHistory | null = (() => {
  const directory = process.env.PUBLIC_SNAPSHOT_DIR;
  if (!directory) return null;
  try {
    const bytes = readFileSync(join(directory, weeklyStatusFile));
    if (bytes.length > weeklyStatusByteLimit) return null;
    const parsed = WeeklyStatusHistorySchema.safeParse(JSON.parse(bytes.toString('utf8')));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
})();
