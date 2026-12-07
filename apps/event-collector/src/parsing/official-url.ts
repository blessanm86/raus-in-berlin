import { SourceError } from '../sources/transport.js';

/** Only the approved origins; route, query and identity rules belong to the venue. */
export function officialUrl(input: string, base: string, origins = [new URL(base).origin]): URL {
  if (!input.trim()) throw new SourceError('policy', 'missing-official-url');
  let url: URL;
  try {
    url = new URL(input, base);
  } catch {
    throw new SourceError('policy', 'invalid-official-url');
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    !origins.includes(url.origin) ||
    url.username ||
    url.password ||
    url.href.includes('#')
  )
    throw new SourceError('policy', 'unsafe-official-url');
  return url;
}
