import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { SourceTextModule } from 'node:vm';
import { parse } from 'yaml';

const root = new URL('../../', import.meta.url);
const workflows = new URL('.github/workflows/', root);
const scripts = /\.m?js$/;
const git = (args, input) => execFileSync('git', args, { cwd: root, input, encoding: 'utf8' });
const tracked = git(['ls-files', '-z']);

for (const file of readdirSync(workflows).filter((name) => /\.ya?ml$/.test(name))) {
  const workflow = parse(readFileSync(new URL(file, workflows), 'utf8'));
  for (const [job, { steps = [] }] of Object.entries(workflow.jobs)) {
    for (const [index, step] of steps.entries()) {
      const rules = step.with?.['sparse-checkout'];
      if (!step.uses?.startsWith('actions/checkout@') || rules == null) continue;

      test(`${file}: ${job}, checkout step ${index + 1} includes static relative imports`, (t) => {
        const dir = mkdtempSync(join(tmpdir(), 'workflow-sparse-checkout-'));
        t.after(() => rmSync(dir, { recursive: true, force: true }));
        const rulesFile = join(dir, 'rules');
        writeFileSync(rulesFile, rules);
        const mode =
          String(step.with['sparse-checkout-cone-mode']) === 'false' ? '--no-cone' : '--cone';
        const selected = new Set(
          git(['sparse-checkout', 'check-rules', '-z', mode, '--rules-file', rulesFile], tracked)
            .split('\0')
            .filter(Boolean),
        );

        // A directory checkout can carry unit tests that its workflow never runs.
        const modules = new Set(
          [...selected].filter((path) => scripts.test(path) && !/\.test\.m?js$/.test(path)),
        );
        const missing = [];
        for (const path of modules) {
          const source = new URL(path, root);
          const { moduleRequests } = new SourceTextModule(readFileSync(source, 'utf8'), {
            identifier: path,
          });
          for (const { specifier } of moduleRequests) {
            if (!/^\.\.?\//.test(specifier)) continue;
            const target = relative(fileURLToPath(root), fileURLToPath(new URL(specifier, source)));
            if (!selected.has(target)) missing.push(`${path} imports ${target}`);
            else if (scripts.test(target)) modules.add(target);
          }
        }
        assert.ok(!missing.length, `Missing from sparse checkout:\n${missing.join('\n')}`);
      });
    }
  }
}
