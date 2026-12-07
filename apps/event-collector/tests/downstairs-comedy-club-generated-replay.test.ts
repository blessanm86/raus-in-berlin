import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { replayCases } from '../acceptance/venue-acceptance.js';
import { generatedProviders } from '../src/generated-venues/index.js';

it.skipIf(!process.env.GITHUB_ACTIONS && !existsSync('/var/run/docker.sock'))(
  'replays the installed downstairs-comedy-club programme',
  async () => {
    const entry = generatedProviders.find(
      (row) => row.slug === 'downstairs-comedy-club' && row.active,
    );
    expect(entry, 'active generated installation').toBeDefined();
    const cases: unknown = JSON.parse(
      readFileSync(
        new URL('./fixtures/downstairs-comedy-club/programme-v1-replay.json', import.meta.url),
        'utf8',
      ),
    );
    await replayCases(await entry!.load(), cases);
  },
  180_000,
);
