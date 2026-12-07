import { Socket } from 'node:net';
import { vi } from 'vitest';

const blocked = () => {
  throw new Error('Network access is disabled in offline tests; inject or mock the transport.');
};
// Block native HTTP(S)/Undici sockets as well as the high-level fetch API.
// Tests may replace these with local fakes; this is an accident guard, not a sandbox.
vi.spyOn(Socket.prototype, 'connect').mockImplementation(blocked);
vi.stubGlobal(
  'fetch',
  vi.fn(async () => blocked()),
);
