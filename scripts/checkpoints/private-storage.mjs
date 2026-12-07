import { privateBlobReader, privateBlobStore } from './vercel.mjs';
import { privateR2Store } from './r2.mjs';

export function privateStorage({ readOnly = false } = {}) {
  const backend = process.env.PRIVATE_STORAGE_BACKEND;
  if (backend === 'r2') return privateR2Store({ readOnly });
  if (backend === undefined || backend === 'blob')
    return readOnly ? privateBlobReader() : privateBlobStore();
  throw Error('Unknown private storage backend');
}
