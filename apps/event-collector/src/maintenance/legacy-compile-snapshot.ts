import { createHash } from 'node:crypto';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { dirname, join, posix } from 'node:path';
import { z } from 'zod';

const safePath = z
  .string()
  .max(400)
  .regex(/^(?:[A-Za-z0-9_@+.-]+\/)*[A-Za-z0-9_@+.-]+$/)
  .refine((path) => path.split('/').every((part) => part !== '.' && part !== '..'));
const snapshotPath = safePath.refine(
  (path) =>
    path === 'package.json' ||
    ['apps/', 'packages/', 'node_modules/'].some((prefix) => path.startsWith(prefix)),
);

export const FullCompileSnapshotSchema = z
  .strictObject({
    entry: snapshotPath,
    files: z
      .array(z.strictObject({ path: snapshotPath, text: z.string().max(524_288) }))
      .min(1)
      .max(1024),
    links: z.array(z.strictObject({ path: snapshotPath, target: snapshotPath })).max(512),
    expected: z.array(safePath).min(1).max(1024),
  })
  .superRefine((request, ctx) => {
    const reject = (message: string) => ctx.addIssue({ code: 'custom', message });
    const paths = new Set<string>();
    const directories = new Set<string>();
    const files = new Set<string>();
    let bytes = 0;
    for (const file of request.files) {
      const length = Buffer.byteLength(file.text);
      if (length > 524_288 || !/\.(?:[cm]?ts|json)$/.test(file.path))
        reject('Invalid compiler input file');
      bytes += length;
      files.add(file.path);
      for (let parent = posix.dirname(file.path); parent !== '.'; parent = posix.dirname(parent)) {
        directories.add(parent);
      }
    }
    for (const row of [...request.files, ...request.links]) {
      if (paths.has(row.path.toLowerCase())) reject('Duplicate compiler path');
      paths.add(row.path.toLowerCase());
    }
    for (const link of request.links) {
      if (
        !link.path.includes('node_modules/') ||
        !directories.has(link.target) ||
        directories.has(link.path)
      )
        reject('Compiler link must point to a staged directory and have no staged children');
      for (let parent = posix.dirname(link.path); parent !== '.'; parent = posix.dirname(parent)) {
        if (paths.has(parent.toLowerCase()))
          reject('Compiler link cannot traverse another staged file or link');
      }
    }
    if (bytes > 8 * 1024 * 1024) reject('Compiler snapshot exceeds its byte limit');
    if (!files.has(request.entry) || !request.entry.endsWith('.ts'))
      reject('Compiler entry must be staged TypeScript');
    if (
      new Set(request.expected).size !== request.expected.length ||
      request.expected.some(
        (path) =>
          !path.startsWith('compiler/') &&
          (!path.startsWith('workspace/') || !files.has(path.slice(10))),
      )
    ) {
      reject('Compiler expectation includes an unstaged or duplicate file');
    }
  });
export type FullCompileSnapshot = z.infer<typeof FullCompileSnapshotSchema>;

export async function stageFullCompileSnapshot(input: string, snapshot: FullCompileSnapshot) {
  const workspace = join(input, 'workspace');
  const manifest = [];
  for (const file of snapshot.files) {
    const path = join(workspace, file.path);
    await mkdir(dirname(path), { recursive: true, mode: 0o755 });
    await writeFile(path, file.text, { mode: 0o444, flag: 'wx' });
    manifest.push({
      path: file.path,
      sha256: createHash('sha256').update(file.text).digest('hex'),
    });
  }
  for (const link of snapshot.links) {
    const path = join(workspace, link.path);
    await mkdir(dirname(path), { recursive: true, mode: 0o755 });
    await symlink(posix.relative(posix.dirname(link.path), link.target), path);
  }
  return createHash('sha256')
    .update(JSON.stringify({ files: manifest, links: snapshot.links }))
    .digest('hex');
}
