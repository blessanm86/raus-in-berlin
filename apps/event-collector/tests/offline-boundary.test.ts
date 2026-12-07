import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { expect, test, vi } from 'vitest';

const message = /Network access is disabled/;
test('default fetch cannot call a venue or model', async () => {
  await expect(fetch('https://example.invalid/programme')).rejects.toThrow(message);
});
test.each([http, https])('native HTTP transport cannot bypass the offline guard', (transport) => {
  expect(() =>
    transport.get(new URL(`${transport === https ? 'https' : 'http'}://example.invalid`)),
  ).toThrow(message);
});
test('direct TCP connections are blocked too', () => {
  expect(() => net.connect({ host: '127.0.0.1', port: 9 })).toThrow(message);
});
test('tests can supply a deterministic transport fake', async () => {
  vi.mocked(fetch).mockResolvedValueOnce(
    new Response('{"events":[]}', { headers: { 'content-type': 'application/json' } }),
  );
  expect(await (await fetch('https://example.invalid/programme')).json()).toEqual({ events: [] });
  await expect(fetch('https://example.invalid/programme')).rejects.toThrow(message);
});
