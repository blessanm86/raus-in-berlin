import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const { VENUE_REPLAY_ROOT, VENUE_REPLAY_CAPTURE } = process.env;
assert(VENUE_REPLAY_ROOT && VENUE_REPLAY_CAPTURE);
const base = (await import(pathToFileURL(`${VENUE_REPLAY_ROOT}/vitest.config.mts`).href)).default;

export default {
  ...base,
  // Never reuse an instrumented module in the ordinary collector suite, or vice versa.
  test: { ...base.test, fsModuleCache: false },
  plugins: [
    ...(base.plugins ?? []),
    {
      name: 'compare-installed-venue-replays',
      enforce: 'pre',
      transform(source: string, id: string) {
        const inject = (anchor: string, replacement: string) => {
          assert.equal(source.split(anchor).length, 2, 'Expected exactly one replay capture point');
          return `import { appendFileSync as saveReplay } from 'node:fs';\n${source.replace(anchor, () => replacement)}`;
        };
        if (id.startsWith(`${VENUE_REPLAY_ROOT}/apps/event-collector/`)) {
          if (/\/maintenance\/venue-engine\.[tj]s$/.test(id)) {
            const call =
              'drive(config, transition, get, hash, parsing, coverageGate, buildVenueObservation)';
            return inject(
              call,
              `${call}.then((result) => {
              saveReplay(process.env.VENUE_REPLAY_CAPTURE, JSON.stringify({ config, result }) + '\\n');
              return result;
            })`,
            );
          }
          if (/\/maintenance\/venue-runtime\.[tj]s$/.test(id)) {
            const close = '        sources,\n      })[0]!;';
            const anchor = '      return gate({';
            assert.equal(
              source.split(anchor).length,
              2,
              'Expected exactly one installed adapter return',
            );
            source = source.replace(anchor, '      const result = gate({');
            return inject(
              close,
              `${close}\n      saveReplay(process.env.VENUE_REPLAY_CAPTURE, JSON.stringify({ provider: result }) + '\\n');\n      return result;`,
            );
          }
        }
      },
    },
  ],
};
