import { resolve } from 'node:path';
import { defaultServices } from '../dist/cli/config.js';
import { createMaintenanceStore } from '../dist/maintenance/candidates.js';
import {
  ReplayRedirectUnsupported,
  replayInstalledProvider,
  replayInstalledProviderSuite,
} from '../dist/maintenance/provider-replay.js';

const [directory, mode, hash, providerId, ...extra] = process.argv.slice(2);
if (
  !directory ||
  !/^[a-f0-9]{64}$/.test(hash ?? '') ||
  extra.length ||
  !((mode === 'suite' && !providerId) || (mode === 'graph' && !!providerId))
) {
  console.error(
    'Usage: provider-replay.mjs EVIDENCE_DIR {graph GRAPH_SHA256 PROVIDER_ID | suite SUITE_SHA256}',
  );
  process.exitCode = 2;
} else
  try {
    const store = createMaintenanceStore(resolve(directory));
    const services = await defaultServices();
    const result =
      mode === 'suite'
        ? await replayInstalledProviderSuite(store, hash, services)
        : await replayInstalledProvider(store, providerId, hash, services);
    console.log(JSON.stringify(result));
    if (
      !(mode === 'suite'
        ? result.previousGood.passed && result.heldOut.passed && result.changedLayout.passed
        : result.passed)
    )
      process.exitCode = 1;
  } catch (error) {
    // Filesystem errors and parser messages can contain authority paths or capture contents.
    console.error(
      error instanceof ReplayRedirectUnsupported
        ? 'Replay refused: replay-redirect-unsupported (recorded redirect hops require a different replay path).'
        : error && typeof error === 'object' && error.code === 'ENOENT'
          ? 'Replay unavailable: an authorized evidence object is missing.'
          : 'Replay refused: invalid evidence, incompatible adapter or unclosed response graph.',
    );
    process.exitCode = 1;
  }
