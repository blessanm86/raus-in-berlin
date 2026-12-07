import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { venueAcceptance } from '../acceptance/venue-acceptance.js';
import { generatedProviders } from '../dist/generated-venues/index.js';

it.skipIf(!process.env.GITHUB_ACTIONS && !existsSync('/var/run/docker.sock'))(
  'qualifies an installed venue offline without promoting candidates after the terminal response fails',
  async () => {
    const evidence = await mkdtemp(join(tmpdir(), 'venue-acceptance-'));
    try {
      const entry = generatedProviders.find(
        ({ slug, active }) => slug === 'eight-mm-bar' && active,
      );
      expect(entry).toBeDefined();
      const load = async (path: string): Promise<unknown> =>
        JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'));
      const report = await venueAcceptance({
        installed: await entry!.load(),
        cases: await load('./fixtures/eight-mm-bar/programme-v1-replay.json'),
        plan: await load('../acceptance/fixtures/eight-mm-bar.json'),
        evidence,
        live: false,
        setStep: () => {},
      });
      expect(report).toMatchObject({
        collect: 'saved graph only',
        replayed: 7,
        stableObservations: 2,
        changedPayloads: 1,
        verifiedFaultPrefix: 3,
        quarantinedObservations: 2,
        quarantinedChangedObservation: true,
      });
    } finally {
      await rm(evidence, { recursive: true, force: true });
    }
  },
  120_000,
);
