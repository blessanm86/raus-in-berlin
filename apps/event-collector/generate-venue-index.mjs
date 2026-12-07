import assert from 'node:assert/strict';
import { lstatSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { catalogIndex, validateCatalog } from '../../scripts/model-policy/admission.mjs';
import { generated, readCatalog, venueCatalogPath } from '../../scripts/model-policy/layout.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const names = await readdir(resolve(root, generated), { withFileTypes: true });
const paths = new Set();
for (const name of names) {
  if (!name.isDirectory()) continue;
  const path = venueCatalogPath(name.name);
  const info = lstatSync(resolve(root, path), { throwIfNoEntry: false });
  if (info) {
    assert(
      info.isFile() && !(info.mode & 0o111) && info.size <= 256 * 1024,
      `Invalid venue catalog: ${path}`,
    );
    paths.add(path);
  }
}
const { rows } = await readCatalog(paths, (path) => readFile(resolve(root, path), 'utf8'));
const catalog = validateCatalog(rows);
for (const [name, body] of [
  ['catalog.json', JSON.stringify(catalog) + '\n'],
  ['index.ts', catalogIndex(catalog)],
]) {
  const path = resolve(root, generated, name);
  const info = lstatSync(path, { throwIfNoEntry: false });
  assert(!info || info.isFile(), `Invalid generated output: ${path}`);
  if (!info || (await readFile(path, 'utf8')) !== body) await writeFile(path, body);
}
