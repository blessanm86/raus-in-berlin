import { readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { legacyRuntimePackageBindings, stageLegacyPackage } from './legacy-package.js';
import { canonical, digest } from './venue-data.js';

const venueParsingModules = ['venue-helpers', 'html', 'primitives'] as const;
const civilTime = new URL('./civil-time.js', import.meta.resolve('@raus-in-berlin/events'));
const compiledParsing = import.meta.url.endsWith('.ts') ? '../../dist/parsing/' : '../parsing/';

function helperFiles() {
  return [
    { path: 'package.json', bytes: Buffer.from('{"type":"module"}') },
    ...venueParsingModules.map((name) => ({
      path: `${name}.js`,
      bytes: readFileSync(new URL(`${compiledParsing}${name}.js`, import.meta.url)),
    })),
    { path: 'civil-time.js', bytes: readFileSync(civilTime) },
  ];
}

function closureHash(files: ReturnType<typeof helperFiles>) {
  const bindings = [
    ...files.map(({ path, bytes }) => ({ path, sha256: digest(bytes) })),
    ...legacyRuntimePackageBindings('htmlparser2'),
  ];
  return digest(
    canonical(bindings.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))),
  );
}

export const venueParsingClosureHash = () => closureHash(helperFiles());

/** Stage only fixed host modules and the pinned HTML closure into the read-only container input. */
export async function stageVenueParsing(input: string) {
  const files = helperFiles();
  const directory = join(input, 'venue-parsing');
  await mkdir(directory, { mode: 0o755 });
  const virtualStoreDirectory = fileURLToPath(
    new URL('../../../../../', import.meta.resolve('htmlparser2')),
  );
  if (!(await stageLegacyPackage(directory, 'htmlparser2', { virtualStoreDirectory }, 'runtime')))
    return null;
  for (const { path, bytes } of files)
    await writeFile(join(directory, path), bytes, { mode: 0o444 });
  return closureHash(files);
}
