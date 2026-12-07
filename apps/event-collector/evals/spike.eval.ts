import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { verifyOfflineGuard } from './offline-guard.mjs';
import { evalite } from 'evalite';
import { reportTrace } from 'evalite/traces';
import { ModeSchema } from './lib/contracts.ts';
import { createOfflineTask, loadFixture, TASK_VERSION, SCORER_VERSION } from './lib/task.ts';
const directory = process.env.BLE40_OUTPUT_DIRECTORY;
const runId = process.env.BLE40_RUN_ID;
if (!directory || !runId)
  throw new Error(
    'Run through the explicit offline harness, which installs guards and supplies a fresh output directory.',
  );
const task = createOfflineTask({
  directory,
  runId,
  mode: ModeSchema.parse(process.env.BLE40_MODE),
  reportTrace: (trace) =>
    reportTrace({
      input: trace.input,
      output: trace.output,
      start: trace.start,
      end: trace.end,
      ...(trace.usage ? { usage: trace.usage } : {}),
    }),
});
const fixture = await loadFixture();
evalite('Genuine SDK offline compatibility — no quality acceptance', {
  data: async () => {
    const proof = await verifyOfflineGuard();
    await writeFile(join(directory, 'offline-guard.json'), JSON.stringify(proof), {
      flag: 'wx',
      mode: 0o600,
    });
    return fixture.cases.map((input) => ({
      input,
      expected: { error: input.expectedError, charge: input.expectedCharge },
    }));
  },
  task: task.task,
  scorers: [{ name: SCORER_VERSION, scorer: ({ input, output }) => task.score(input, output) }],
  columns: ({ input, output }) => [
    { label: 'case/task', value: `${input.id}/${TASK_VERSION}` },
    { label: 'attempt', value: output.attemptId },
    { label: 'generation', value: output.generationId },
  ],
});
