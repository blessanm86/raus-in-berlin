import { privateR2Store } from './r2.mjs';

export function privateStorage({ readOnly = false } = {}) {
  if (process.env.PRIVATE_STORAGE_BACKEND !== 'r2')
    throw Error('PRIVATE_STORAGE_BACKEND must be r2');
  return privateR2Store({ readOnly });
}
