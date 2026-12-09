import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const maxCacheBytes = 128 * 1024 ** 2;
const overhead = 12 + 16; // GCM nonce and tag

/** Actions base-branch caches are readable by PRs. Persist ciphertext and opaque names only. */
export function immutableObjectCache(directory, token) {
  const key = hkdfSync('sha256', token, '', 'raus-in-berlin:blob-object-cache:v1', 64);
  const encryptionKey = Buffer.from(key, 0, 32);
  const nameKey = Buffer.from(key, 32, 32);
  const filename = (id) => join(directory, createHmac('sha256', nameKey).update(id).digest('hex'));
  const discard = (path) => rm(path, { force: true }).catch(() => {});
  async function safeDirectory() {
    await mkdir(directory, { mode: 0o700 }).catch((error) => {
      if (error.code !== 'EEXIST') throw error;
    });
    if (!(await lstat(directory)).isDirectory()) throw Error('Unsafe object cache directory');
  }
  return {
    async read(id, maxBytes, validate) {
      const path = filename(id);
      try {
        await safeDirectory();
      } catch {
        return null;
      }
      try {
        const file = await open(
          path,
          constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        );
        let entry;
        try {
          const stat = await file.stat();
          if (!stat.isFile() || stat.size < overhead || stat.size > maxBytes + overhead)
            throw Error('Invalid cache entry size');
          entry = Buffer.alloc(stat.size);
          if ((await file.read(entry)).bytesRead !== entry.length) throw Error('Short cache entry');
        } finally {
          await file.close();
        }
        const decrypt = createDecipheriv('aes-256-gcm', encryptionKey, entry.subarray(0, 12));
        decrypt.setAAD(Buffer.from(id));
        decrypt.setAuthTag(entry.subarray(12, overhead));
        const bytes = Buffer.concat([decrypt.update(entry.subarray(overhead)), decrypt.final()]);
        if (!validate(bytes)) throw Error('Invalid cached object');
        const now = new Date();
        await utimes(path, now, now).catch(() => {});
        return bytes;
      } catch (error) {
        if (error.code !== 'ENOENT') await discard(path);
        return null;
      }
    },
    async write(id, bytes) {
      const path = filename(id);
      const nonce = randomBytes(12);
      const temp = `${path}.${nonce.toString('hex')}.tmp`;
      try {
        await safeDirectory();
      } catch {
        return;
      }
      try {
        // Retain recently used entries; a growing cache must not outlive remote retention unbounded.
        const entries = [];
        let total = bytes.length + overhead;
        for (const name of await readdir(directory)) {
          if (!/^[a-f0-9]{64}$/.test(name)) continue;
          const item = join(directory, name);
          if (item === path) continue;
          const stat = await lstat(item);
          if (!stat.isFile()) continue;
          entries.push({ path: item, size: stat.size, time: stat.mtimeMs });
          total += stat.size;
        }
        for (const entry of entries.sort((a, b) => a.time - b.time)) {
          if (total <= maxCacheBytes) break;
          await rm(entry.path);
          total -= entry.size;
        }
        if (total > maxCacheBytes) return;
        const encrypt = createCipheriv('aes-256-gcm', encryptionKey, nonce);
        encrypt.setAAD(Buffer.from(id));
        const body = Buffer.concat([encrypt.update(bytes), encrypt.final()]);
        await writeFile(temp, Buffer.concat([nonce, encrypt.getAuthTag(), body]), {
          flag: 'wx',
          mode: 0o600,
        });
        await rename(temp, path);
      } catch {
        // The local cache is an optimization, never a prerequisite to accessing storage.
        await discard(temp);
      }
    },
  };
}
