import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { venueAcceptance } from '../acceptance/venue-acceptance.js';
import { generatedProviders } from '../dist/generated-venues/index.js';
import { ReplayInputSchema } from '../dist/maintenance/venue-contract.js';

it.skipIf(!process.env.GITHUB_ACTIONS && !existsSync('/var/run/docker.sock'))(
  'reports native captures and preserves saved facts after the terminal response fails',
  async () => {
    const evidence = await mkdtemp(join(tmpdir(), 'venue-acceptance-'));
    try {
      const entry = generatedProviders.find(
        ({ slug, active }) => slug === 'eight-mm-bar' && active,
      );
      expect(entry).toBeDefined();
      const load = async (path: string): Promise<unknown> =>
        JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'));
      const cases = await load('./fixtures/eight-mm-bar/programme-v1-replay.json');
      const { referenceTime, responses } = ReplayInputSchema.parse(
        (cases as { id: string; input: unknown }[]).find(({ id }) => id === 'december-excerpt')
          ?.input,
      );
      // The authorized-native branch sees a different body from the saved replay.
      const native = responses.map((row, index) => ({
        ...row,
        body: row.body + ' '.repeat(index + 1),
      }));
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(referenceTime));
      await vi.mocked(fetch).withImplementation(
        async (url) => {
          const row = native.find((item) => item.url === url);
          if (!row) throw new Error(`Unexpected native request: ${url}`);
          return new Response(row.body, { headers: { 'content-type': row.contentType! } });
        },
        async () => {
          const report = await venueAcceptance({
            installed: await entry!.load(),
            cases,
            plan: await load('../acceptance/fixtures/eight-mm-bar.json'),
            evidence,
            live: true,
            setStep: () => {},
          });
          expect(report).toMatchObject({
            collect: 'native + saved graph',
            native: {
              eventCount: 2,
              captureHashes: native
                .map(({ body }) => createHash('sha256').update(body).digest('hex'))
                .sort(),
            },
            replayed: 7,
            stableObservations: 2,
            changedPayloads: 1,
            verifiedFaultPrefix: 3,
            quarantinedObservations: 2,
            quarantinedChangedObservation: true,
          });
        },
      );
    } finally {
      vi.useRealTimers();
      await rm(evidence, { recursive: true, force: true });
    }
  },
  120_000,
);
