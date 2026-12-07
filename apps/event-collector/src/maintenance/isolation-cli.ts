import { readFile } from 'node:fs/promises';
import { createParserIsolation, IsolationConfigSchema } from './isolation.js';

// Explicit compatibility probe only. No candidate, model, collection or pull path.
const args = process.argv.slice(2);
if (args.length !== 2 || args[0] !== '--config') {
  process.stderr.write(
    'Usage: node dist/maintenance/isolation-cli.js --config /absolute/runtime.json\n',
  );
  process.exitCode = 2;
} else {
  try {
    const config = IsolationConfigSchema.parse(JSON.parse(await readFile(args[1]!, 'utf8')));
    const result = await createParserIsolation(config).verify();
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exitCode = result.verified ? 0 : 2;
  } catch {
    process.stderr.write(
      'Isolation configuration or verification failed; execution remains closed.\n',
    );
    process.exitCode = 2;
  }
}
