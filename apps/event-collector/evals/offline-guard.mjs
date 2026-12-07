import { Socket } from 'node:net';
import { syncBuiltinESMExports } from 'node:module';
const message =
  'Network access is disabled in the offline Evalite compatibility spike; use injected fake HTTP.';
const blocked = () => {
  throw new Error(message);
};
const fetchBlocked = async () => blocked();
Socket.prototype.connect = blocked;
globalThis.fetch = fetchBlocked;
syncBuiltinESMExports();
/** Check installed function identity BEFORE a probe, so a missing guard never makes a real connection. */
export async function verifyOfflineGuard() {
  if (Socket.prototype.connect !== blocked || globalThis.fetch !== fetchBlocked)
    throw new Error('Offline guard missing or replaced; refuse network probes and tasks');
  let fetchRejected = false,
    socketRejected = false;
  try {
    await fetch('https://offline-guard.invalid/');
  } catch (error) {
    fetchRejected = error instanceof Error && error.message === message;
  }
  const socket = new Socket();
  try {
    socket.connect({ host: 'offline-guard.invalid', port: 443 });
  } catch (error) {
    socketRejected = error instanceof Error && error.message === message;
  } finally {
    socket.destroy();
  }
  if (!fetchRejected || !socketRejected) throw new Error('Offline guard self-test failed');
  return { verifiedInWorker: true, fetchBlocked: true, socketBlocked: true };
}
