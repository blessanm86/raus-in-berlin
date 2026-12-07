import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { writePublicSnapshot } from './write.js';
export async function snapshotMain(args: string[]): Promise<number> {
  try {
    const { values } = parseArgs({
      args,
      options: {
        master: { type: 'string' },
        output: { type: 'string' },
        now: { type: 'string' },
        location: { type: 'string', multiple: true },
        help: { type: 'boolean' },
      },
      strict: true,
      allowPositionals: false,
    });
    if (values.help) {
      process.stdout.write(
        'snapshot --master <master.json> --output <public.json> [--now <ISO instant>] [--location <location:id> ...]\n',
      );
      return 0;
    }
    if (!values.master || !values.output) throw new Error('Required snapshot paths missing');
    await writePublicSnapshot({
      masterPath: values.master,
      outputPath: values.output,
      ...(values.now === undefined ? {} : { now: values.now }),
      ...(values.location === undefined ? {} : { locationIds: values.location }),
    });
    return 0;
  } catch {
    // Validation errors may contain rejected source text, paths or credential-bearing URLs.
    process.stderr.write(
      'Snapshot failed: verify the master, output path, clock and location scope.\n',
    );
    return 1;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  process.exitCode = await snapshotMain(process.argv.slice(2));
