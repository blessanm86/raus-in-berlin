export function verifyOfflineGuard(): Promise<{
  verifiedInWorker: true;
  fetchBlocked: true;
  socketBlocked: true;
}>;
