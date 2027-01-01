import { onTestFailed, onTestFinished } from 'vitest';
import type * as Isolation from '../../dist/maintenance/isolation.js';

type Phase = 'verify' | 'compile' | 'replay';
type Entry = {
  phase: Phase;
  status: string;
  code?: string;
  probe?: string;
  exitCode?: number | null;
  timedOut?: true;
  cleanupConfirmed?: false;
};

let active: Entry[] | undefined;

export function reportHostedIsolationOnFailure() {
  const trace: Entry[] = [];
  active = trace;
  onTestFailed(() => {
    if (trace.length) console.error(`[hosted-isolation] ${JSON.stringify(trace)}`);
  });
  onTestFinished(() => {
    active = undefined;
  });
}

// Observe the real sandbox only in tests that request failure diagnostics. None
// of its arguments, guest output, paths or error messages enter the trace.
export function observeHostedIsolation(actual: typeof Isolation): typeof Isolation {
  return {
    ...actual,
    createHostedVenueIsolation() {
      const sandbox = actual.createHostedVenueIsolation();
      const trace = active;
      if (!trace) return sandbox;

      const record = (entry: Entry) => {
        if (trace.length === 12) trace.shift();
        trace.push(entry);
        return entry;
      };

      async function observe<T extends { status: string; code?: string; exitCode?: number | null }>(
        phase: 'compile' | 'replay',
        run: () => Promise<T>,
      ) {
        const entry = record({ phase, status: 'pending' });
        const result = await run();
        entry.status = result.status;
        if (result.code !== undefined) entry.code = result.code;
        if (result.exitCode !== undefined) entry.exitCode = result.exitCode;
        if (result.code === 'wall-time-cap') entry.timedOut = true;
        if (result.code === 'container-cleanup-unconfirmed') entry.cleanupConfirmed = false;
        return result;
      }

      return {
        async verify(signal, recordFailure) {
          const entry = record({ phase: 'verify', status: 'pending' });
          const result = await sandbox.verify(signal, (failure) => {
            record({
              phase: 'verify',
              status: 'failed-probe',
              probe: failure.name,
              exitCode: failure.exitCode,
              ...(failure.name === 'cleanup' && { cleanupConfirmed: false }),
            });
            recordFailure?.(failure);
          });
          entry.status = result.verified ? 'verified' : 'unavailable';
          entry.code = result.code;
          return result;
        },
        compileTransition: (...args) =>
          observe('compile', () => sandbox.compileTransition(...args)),
        executeGraphDigest: (...args) =>
          observe('replay', () => sandbox.executeGraphDigest(...args)),
      };
    },
  };
}
