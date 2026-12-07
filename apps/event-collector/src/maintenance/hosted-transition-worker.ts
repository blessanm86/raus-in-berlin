/* Staged as a fixed entry point. The host loads this file as bytes, never as code. */
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import type { VenueHelpers } from '../parsing/venue-helpers.js';
import { MAX_VENUE_RESPONSE_BYTES } from './venue-response-limit.js';

if (process.versions.node !== process.argv[2]) process.exit(1);

const stage = './venue-parsing/';
const { venueParsingHelpers } = await import(stage + 'venue-helpers.js');
const { resolveBerlinCivilTime } = await import(stage + 'civil-time.js');
// The workspace's Node 24 types do not yet declare the Node 26 API.
const permissions = process.permission as typeof process.permission & {
  drop?: (scope: string) => void;
};
if (
  !permissions?.has('fs.read', new URL(import.meta.url).pathname) ||
  typeof permissions.drop !== 'function' ||
  ['fs.write', 'net', 'child', 'worker', 'addons', 'ffi', 'wasi', 'inspector'].some((scope) =>
    permissions.has(scope),
  )
)
  process.exit(1);
permissions.drop('fs.read');
if (permissions.has('fs.read', new URL(import.meta.url).pathname)) process.exit(1);

function freeze(value: unknown): unknown {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
const helpers: VenueHelpers = Object.freeze({
  ...venueParsingHelpers(resolveBerlinCivilTime),
  sha256(text: string) {
    if (typeof text !== 'string' || Buffer.byteLength(text) > MAX_VENUE_RESPONSE_BYTES)
      throw Error('hash-input-limit');
    return createHash('sha256').update(text).digest('hex');
  },
});
async function send(line: string) {
  const frame = line.replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  const bounded =
    Buffer.byteLength(frame) > 8388608 + Buffer.byteLength('{"value":}')
      ? '{"outputLimit":true}'
      : frame;
  if (!process.stdout.write(bounded + '\n')) await once(process.stdout, 'drain');
}

let transition: ((input: unknown, helpers: VenueHelpers) => unknown) | undefined;
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  if (!transition) {
    const code = JSON.parse(line);
    if (typeof code !== 'string' || Buffer.byteLength(code) > 49152) process.exit(1);
    const parser = await import(
      'data:text/javascript;base64,' + Buffer.from(code).toString('base64')
    );
    if (typeof parser.transition !== 'function') process.exit(1);
    transition = parser.transition;
    await send('{"ready":true}');
  } else {
    const parsed = JSON.parse(line);
    if (parsed === null) {
      // Host-owned end of graph.
      await send('{"closed":true}');
      process.stdin.destroy();
      break;
    }
    const input = freeze(parsed);
    let value: unknown;
    try {
      value = await transition(input, helpers);
    } catch (error) {
      // Preserve the graph's parser diagnostics, not stack traces or worker stderr.
      await send(
        JSON.stringify({ error: error instanceof Error ? error.message : 'transition-failed' }),
      );
      continue;
    }
    // Keep this identical to the graph engine's transition-output limit.
    const result = JSON.stringify(value);
    if (result === undefined) {
      await send('{"error":"transition-output-invalid"}');
      continue;
    }
    if (Buffer.byteLength(result) > 8388608) {
      await send('{"outputLimit":true}');
      continue;
    }
    await send('{"value":' + result + '}');
  }
}
