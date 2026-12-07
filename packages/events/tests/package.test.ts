import { expect, test } from 'vitest';

test('shared ESM package resolves through its published entry point', async () => {
  await expect(import('@raus-in-berlin/events')).resolves.toBeDefined();
});
