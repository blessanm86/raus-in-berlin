import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { HTML_PACKAGE_PINS } from './legacy-html-pin.js';

// ESM decode entry of entities 4.5.0, pinned from the npm tarball covered by pnpm-lock.yaml.
export const LEGACY_PACKAGE_SPECIFIERS = [
  'entities/lib/decode.js',
  'domutils',
  'htmlparser2',
] as const;
export type LegacyPackageSpecifier = (typeof LEGACY_PACKAGE_SPECIFIERS)[number];
export interface LegacyPackageLocations {
  packageDirectory?: string;
  virtualStoreDirectory?: string;
}
export const LEGACY_HTML_PACKAGE_CAP = 256 * 1024;
const FILES = [
  {
    path: 'lib/esm/decode.d.ts',
    bytes: 8102,
    sha256: '06bbe96067a68760d476474e023a3e8419cd1396f93e1873a78e1777eff9cec4',
  },
  {
    path: 'lib/esm/decode.js',
    bytes: 19810,
    sha256: 'cf3b65f4843c7dde17e938492454a95c6c24cff25cb6e9355ba915f37de1ca1f',
  },
  {
    path: 'lib/esm/decode_codepoint.d.ts',
    bytes: 765,
    sha256: '2da7228d3bb5034d91ddd4d3086d9d37e4a68a788fecc6c2dacb5d1726dc2e1d',
  },
  {
    path: 'lib/esm/decode_codepoint.js',
    bytes: 2112,
    sha256: '9da79851b2a0213ba13ba8a393a730f9f9779d111baf6d6f6f335a8fb091537e',
  },
  {
    path: 'lib/esm/generated/decode-data-html.d.ts',
    bytes: 108,
    sha256: '743b09d49d5eb129c306c1aa3c7b4297527bf24b651f4b67ee16b770eae342dd',
  },
  {
    path: 'lib/esm/generated/decode-data-html.js',
    bytes: 47724,
    sha256: 'd7d493875740395ad71eaee1457a4e0d53feb5d82eaae98a8640e57754fcb2ac',
  },
  {
    path: 'lib/esm/generated/decode-data-xml.d.ts',
    bytes: 107,
    sha256: '0a334c6246c816b8c8d85fb21b22681dc01897aafe11294ba60e38c4b327adff',
  },
  {
    path: 'lib/esm/generated/decode-data-xml.js',
    bytes: 279,
    sha256: 'c016ab8ce42a686bfe2267c25120ac3440a4db292cc91399ffa91831e995adbe',
  },
  {
    path: 'lib/esm/package.json',
    bytes: 18,
    sha256: '1239d4d885dcad42201a27ed9324f8f0f760b78700d8db9ced39a511cffe7eae',
  },
  {
    path: 'package.json',
    bytes: 2883,
    sha256: 'c92f657f679669a91bc32cd98f0b4812b3f4a9c6f3b3af3022a70cb25b7efc7c',
  },
] as const;
type PackageStage = 'compile' | 'runtime';
type FilePin = { path: string; bytes: number; sha256: string };
type PackagePin = { name: string; version: string; files: readonly FilePin[] };
const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const decodePin = { name: 'entities', version: '4.5.0', files: FILES };
const htmlPins: PackagePin[] = HTML_PACKAGE_PINS.map((pin) =>
  pin.name === 'entities' ? { ...pin, files: [...FILES, ...pin.files] } : pin,
);

function packagesFor(specifier: LegacyPackageSpecifier): readonly PackagePin[] {
  switch (specifier) {
    case 'entities/lib/decode.js':
      return [decodePin];
    case 'domutils':
      return htmlPins.filter((pin) => pin.name !== 'htmlparser2');
    case 'htmlparser2':
      return htmlPins;
  }
}

export function legacyPackageHash(specifier: LegacyPackageSpecifier) {
  return specifier === 'entities/lib/decode.js'
    ? sha(JSON.stringify(FILES))
    : sha(JSON.stringify({ specifier, packages: packagesFor(specifier) }));
}

export function legacyRuntimePackageBindings(specifier: LegacyPackageSpecifier) {
  return packagesFor(specifier).flatMap((pin) =>
    pin.files
      .filter((file) => includedInStage(pin.name, file.path, 'runtime', false))
      .map((file) => ({ path: `node_modules/${pin.name}/${file.path}`, sha256: file.sha256 })),
  );
}

export function legacyPackageDeclarations(
  specifier: LegacyPackageSpecifier,
  includeDecodeDeclarations: boolean,
) {
  return packagesFor(specifier).flatMap((pin) =>
    pin.files
      .filter(
        (file) =>
          file.path.endsWith('.d.ts') &&
          includedInStage(pin.name, file.path, 'compile', includeDecodeDeclarations),
      )
      .map((file) => join('node_modules', pin.name, file.path)),
  );
}

function includedInStage(
  name: string,
  path: string,
  stage: PackageStage,
  includeDecodeDeclarations: boolean,
) {
  if (path.endsWith('.json')) return true;
  if (stage === 'runtime') return path.endsWith('.js');
  return path.endsWith('.d.ts') && (name !== 'entities' || includeDecodeDeclarations);
}

export function legacyPackageBytes(
  specifier: LegacyPackageSpecifier,
  stage: PackageStage,
  includeDecodeDeclarations: boolean,
) {
  return packagesFor(specifier)
    .flatMap((pin) =>
      pin.files.filter((file) =>
        includedInStage(pin.name, file.path, stage, includeDecodeDeclarations),
      ),
    )
    .reduce((total, file) => total + file.bytes, 0);
}

async function readPinnedLegacyPackage(directory: string, pins: readonly FilePin[]) {
  const files = [];
  try {
    for (const pin of pins) {
      const file = await open(
        join(directory, pin.path),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.size !== pin.bytes) return null;
        const data = Buffer.alloc(pin.bytes);
        let offset = 0;
        while (offset < data.length) {
          const { bytesRead } = await file.read(data, offset, data.length - offset, offset);
          if (!bytesRead) return null;
          offset += bytesRead;
        }
        if (sha(data) !== pin.sha256) return null;
        files.push({ path: pin.path, data });
      } finally {
        await file.close();
      }
    }
    return files;
  } catch {
    return null;
  }
}

export async function stageLegacyPackage(
  moduleRoot: string,
  specifier: LegacyPackageSpecifier,
  locations: LegacyPackageLocations,
  stage: PackageStage,
  includeDecodeDeclarations = false,
) {
  for (const pin of packagesFor(specifier)) {
    const directory =
      specifier === 'entities/lib/decode.js'
        ? locations.packageDirectory
        : locations.virtualStoreDirectory &&
          join(
            locations.virtualStoreDirectory,
            pin.name + '@' + pin.version,
            'node_modules',
            pin.name,
          );
    if (!directory) return false;
    const files = await readPinnedLegacyPackage(directory, pin.files);
    if (!files) return false;
    for (const { path, data } of files) {
      if (!includedInStage(pin.name, path, stage, includeDecodeDeclarations)) continue;
      const target = join(moduleRoot, 'node_modules', pin.name, path);
      await mkdir(dirname(target), { recursive: true, mode: 0o755 });
      await writeFile(target, data, { mode: 0o444, flag: 'wx' });
    }
  }
  return true;
}
