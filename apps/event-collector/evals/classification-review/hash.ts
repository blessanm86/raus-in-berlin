import { createHash } from 'node:crypto';
/** Review hashes must not import a model task/client merely to hash immutable evidence. */
export const digest = (value: string | Uint8Array) =>
  createHash('sha256').update(value).digest('hex');
