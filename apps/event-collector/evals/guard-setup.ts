// Runs inside the actual Evalite Vitest worker, separately from the ordinary test setup.
import { verifyOfflineGuard } from './offline-guard.mjs';
await verifyOfflineGuard();
