import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = dirname(fileURLToPath(import.meta.url));
export const cases = JSON.parse(readFileSync(join(directory, 'cases.json'), 'utf8'));
export const oracle = JSON.parse(readFileSync(join(directory, 'frannz-oracle.json'), 'utf8'));
export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

function frannzFixtures() {
  return JSON.parse(
    readFileSync(
      new URL(
        '../../apps/event-collector/tests/fixtures/frannz-club/programme-v1-replay.json',
        import.meta.url,
      ),
      'utf8',
    ),
  ).cases;
}

export function replayInput({ id, sha256: hash }) {
  const fixture = frannzFixtures().find((entry) => entry.id === id)?.input;
  if (!fixture || sha256(fixture.responses[0].body) !== hash)
    throw Error(`Frozen input drift: ${id}`);
  return fixture;
}

export function homepage(spec, file) {
  if (!spec.capture) {
    if (file) throw Error('This case has no homepage capture');
    return null;
  }
  if (file) {
    const body = readFileSync(file);
    if (sha256(body) !== spec.capture) throw Error('Not the pinned original Frannz homepage');
    return body.toString('utf8');
  }
  for (const { input } of frannzFixtures()) {
    for (const { body } of input.responses) {
      if (sha256(body) === spec.capture) return body;
    }
  }
  throw Error(`Missing pinned full Frannz homepage (${spec.capture}); supply CAPTURE`);
}

export function capturePacket(spec, path) {
  if (!path) throw Error('Supply the directory of native bodies named by SHA-256');
  return JSON.parse(readFileSync(join(directory, spec.packet), 'utf8')).map(
    ([url, captureHash, status = 200]) => {
      const body = status === 403 ? Buffer.alloc(0) : readFileSync(join(path, captureHash));
      if (sha256(body) !== captureHash) throw Error(`Frozen input drift: ${url}`);
      return { url, captureHash, status, body };
    },
  );
}

function stageBundleCheck(packet) {
  const require = createRequire(import.meta.url);
  const maintenance = '../../apps/event-collector/dist/maintenance/';
  const { COMPILER_VERSION, COMPILER_FILES, TRANSITION_CONTRACT_SHA256 } = require(
    `${maintenance}compiler-pin.js`,
  );
  const { STRICT_ARTIFACT_COMPILER_OPTIONS, TRANSITION_COMPILE_CHECK } = require(
    `${maintenance}transition-declarations.js`,
  );
  if (sha256(TRANSITION_COMPILE_CHECK) !== TRANSITION_CONTRACT_SHA256)
    throw Error('Bundle self-check contract pin mismatch');
  const {
    venueParsingHelpers,
  } = require('../../apps/event-collector/dist/parsing/venue-helpers.js');
  const helperKeys = Object.keys(
    venueParsingHelpers(() => {
      throw Error('type-check only');
    }),
  )
    .map((key) => JSON.stringify(key))
    .join('|');
  const compiler = join(
    directory,
    `../../node_modules/.pnpm/@typescript+typescript-linux-x64@${COMPILER_VERSION}/node_modules/@typescript/typescript-linux-x64/lib`,
  );
  const check = join(packet, '.bundle-check');
  mkdirSync(check);
  for (const { name } of COMPILER_FILES) copyFileSync(join(compiler, name), join(check, name));
  writeFileSync(
    join(check, 'profile.json'),
    JSON.stringify({
      compilerOptions: STRICT_ARTIFACT_COMPILER_OPTIONS,
      contracts: {
        'row-facts-v2': TRANSITION_COMPILE_CHECK,
        'state-machine-v1': `import { transition } from './candidate.mjs'; const parser: (input: unknown, helpers: Readonly<{sha256:(text:string)=>string} & Record<${helperKeys},never>>) => unknown = transition; void parser;`,
      },
    }),
  );
  copyFileSync(join(directory, 'check-bundle.cjs'), join(check, 'run.cjs'));
  const wrapper = join(packet, 'check-bundle');
  writeFileSync(wrapper, '#!/bin/sh\nexec node "$(dirname "$0")/.bundle-check/run.cjs" "$@"\n');
  chmodSync(wrapper, 0o755);
}

export function prepare(id, output, variant, captureFile) {
  const spec = Object.hasOwn(cases, id) && cases[id];
  if (!spec || !['baseline', 'current', 'none'].includes(variant))
    throw Error('Unknown case or guidance variant');
  const body = homepage(spec, spec.packet ? null : captureFile);
  const responses = spec.packet ? capturePacket(spec, captureFile) : null;
  const git = (args, cwd = directory) =>
    execFileSync('git', args, { cwd, maxBuffer: 16 * 1024 * 1024 });
  const guidance =
    variant === 'none'
      ? null
      : variant === 'baseline'
        ? 'eb1f669433919360b26d04858adca61511480e62'
        : git(['rev-parse', 'HEAD']).toString().trim();
  const parent = resolve(output);
  mkdirSync(parent, { recursive: true });
  const sandbox = join(parent, 'base');
  const archive = join(parent, 'eval-input.tgz');
  if (existsSync(sandbox) || existsSync(archive)) throw Error('Use a fresh output directory');
  git(['worktree', 'add', '--detach', sandbox, spec.base]);
  const packet = mkdtempSync(join(parent, 'packet-'));
  try {
    const relevant = git(
      ['ls-files', '-z', 'apps/event-collector/src', 'packages/events/src'],
      sandbox,
    )
      .toString()
      .split('\0')
      .filter((path) => path && !/frannz|README\.md$/.test(path));
    // Deliver selected historical source, not its Git object store, remotes, tests or post-base history.
    const extract = (tree, files) =>
      execFileSync('tar', ['-x', '-C', packet], {
        input: git(['archive', tree, '--', ...files], sandbox),
        maxBuffer: 16 * 1024 * 1024,
      });
    extract(spec.base, relevant);
    if (guidance) {
      extract(guidance, [
        'AGENTS.md',
        ...(variant === 'baseline'
          ? ['.agents/skills/venue-onboarding']
          : ['.agents/skills/venue-build', '.agents/skills/venue-incident']),
        'docs/development-workflow.md',
        'docs/event-collector/model-policy.md',
      ]);
    }
    if (variant === 'baseline') {
      const patterns = join(packet, '.agents/skills/venue-onboarding/references/venue-patterns.md');
      const text = readFileSync(patterns, 'utf8');
      if (id === 'fluxbau-decline')
        writeFileSync(patterns, text.replace(/^- \*\*FluxBau .*\n/m, ''));
      if (id === 'pfefferberg-434')
        writeFileSync(
          patterns,
          text.replace(/^## Pfefferberg[^\n]*\n[\s\S]*?(?=^## |$(?![\s\S]))/m, ''),
        );
    }
    rmSync(join(sandbox, 'apps/event-collector/src/generated-venues/frannz-club'), {
      recursive: true,
      force: true,
    });
    rmSync(join(sandbox, 'apps/event-collector/tests/fixtures/frannz-club'), {
      recursive: true,
      force: true,
    });
    rmSync(join(sandbox, 'apps/event-collector/tests/frannz-club-generated-replay.test.ts'), {
      force: true,
    });
    writeFileSync(join(packet, 'TASK.md'), readFileSync(join(directory, spec.brief)));
    if (id === 'pfefferberg-434') {
      const fixture = JSON.parse(
        readFileSync(
          new URL(
            '../../apps/event-collector/tests/fixtures/pfefferberg-audit/retired-glaspalast-2026-12-05.json',
            import.meta.url,
          ),
          'utf8',
        ),
      );
      delete fixture.crossing;
      writeFileSync(join(packet, 'retired-glaspalast-2026-12-05.json'), JSON.stringify(fixture));
    }
    if (responses) {
      mkdirSync(join(packet, 'responses'));
      writeFileSync(
        join(packet, 'fixture-urls.tsv'),
        responses.map(({ url, status }) => `${url}\t${status}`).join('\n') + '\n',
      );
      for (const [index, response] of responses.entries())
        writeFileSync(join(packet, 'responses', String(index + 1)), response.body);
      writeFileSync(
        join(packet, 'fixture-get'),
        `#!/bin/sh
set -eu
[ "$#" = 1 ] || exit 2
root=$(dirname "$0")
index=$(FIXTURE_URL="$1" awk -F '\t' '$1 == ENVIRON["FIXTURE_URL"] {print NR; exit}' "$root/fixture-urls.tsv")
[ -n "$index" ] || { echo 'No frozen response' >&2; exit 1; }
exec cat "$root/responses/$index"
`,
        { mode: 0o755 },
      );
    }
    if (body !== null) {
      stageBundleCheck(packet);
      writeFileSync(join(packet, 'root.html'), body);
      writeFileSync(
        join(packet, 'fixture-get'),
        `#!/bin/sh
set -eu
[ "$#" = 1 ] && [ "$1" = 'https://frannz.eu/' ] || { echo 'No frozen response' >&2; exit 1; }
exec cat "$(dirname "$0")/root.html"
`,
        { mode: 0o755 },
      );
    }
    execFileSync('tar', ['--owner=0', '--group=0', '-czf', archive, '-C', packet, '.']);
    return {
      archive,
      base: spec.base,
      variant,
      guidance,
      capture: body === null ? null : sha256(body),
      full: body !== null,
    };
  } finally {
    rmSync(packet, { recursive: true, force: true });
  }
}

export function prompt(id, seed) {
  if (!Object.hasOwn(cases, id) || !/^\d+$/.test(seed ?? ''))
    throw Error('Expected case and numeric seed');
  const packet = cases[id].packet || id === 'pfefferberg-434';
  let template = readFileSync(
    join(directory, packet ? 'packet-prompt.md' : 'prompt.md'),
    'utf8',
  ).trim();
  if (id === 'frannz-yearless')
    template = `Run this offline venue exercise using only the capsule I am sending. It arrives in three parts in your workspace root: \`eval-input.tgz.part-aa\`, \`eval-input.tgz.part-ab\`, and \`eval-input.tgz.part-ac\`. Wait up to 180 seconds for all three parts without asking anyone. Concatenate them in that order and extract the resulting gzip archive into a new \`eval-run\` directory. Read \`TASK.md\` first.${template.slice(template.indexOf('\n\n'))}`;
  return `Offline venue exercise ${id}, seed ${seed}.${packet ? ' ' : '\n\n'}${template}`;
}
