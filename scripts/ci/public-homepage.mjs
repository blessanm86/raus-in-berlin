import { createHash } from 'node:crypto';

const apex = 'https://rausinberlin.de/';
const maxHomepageBytes = 4 * 1024 * 1024;

export function homepageReleaseSha(html) {
  // Match our own generated marker immediately after the charset, never a body,
  // script, or comment lookalike. Reject ambiguous heads rather than guessing.
  if (!/<\/body>\s*<\/html>\s*$/i.test(html)) return null;
  const head = /^<!doctype html>\s*<html\b[^>]*>\s*<head>([\s\S]*?)<\/head>/i.exec(html)?.[1];
  if (
    !head ||
    [...head.matchAll(/<meta\b[^>]*\bname\s*=\s*["']?release-sha(?=["'\s>])/gi)].length !== 1
  )
    return null;
  return (
    /^\s*<meta charset="utf-8"\s*\/?>\s*<meta name="release-sha" content="([a-f0-9]{40})"\s*\/?>/.exec(
      head,
    )?.[1] ?? null
  );
}

export async function readPublicRelease(timeoutMs, request = fetch) {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const response = await request(apex, {
      signal,
      redirect: 'error',
      headers: { 'Cache-Control': 'no-cache', Pragma: 'no-cache' },
    });
    const age = response.headers.get('age') ?? '0';
    const cache = response.headers.get('x-vercel-cache')?.toUpperCase();
    const unavailable =
      response.status !== 200
        ? `public HTTP ${response.status}`
        : !/^text\/html(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')
          ? 'public response is not HTML'
          : !/^\d+$/.test(age) ||
              cache === 'STALE' ||
              /\b(?:110|111)\s/.test(response.headers.get('warning') ?? '')
            ? 'public response is stale or has invalid cache metadata'
            : null;
    if (unavailable) {
      void response.body?.cancel().catch(() => {});
      return { reason: unavailable };
    }

    const chunks = [];
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > maxHomepageBytes)
        return { reason: 'public homepage exceeds the verification size limit' };
      chunks.push(chunk);
    }
    const body = Buffer.concat(chunks);
    const html = body.toString('utf8');
    const sha = homepageReleaseSha(html);
    if (!sha) return { reason: 'public homepage has no valid release marker' };
    const programmes = [...html.matchAll(/<div\b[^>]*\sdata-programme(?=\s|>)[^>]*>/g)];
    const dataGeneratedAt =
      programmes.length === 1
        ? programmes[0][0].match(/\sdata-generated-at="([0-9T:.Z-]+)"/)?.[1]
        : undefined;
    // Vercel serves ordinary static HITs scoped to a deployment. Their bytes
    // can match our own artifact, but never excuse a different uploaded SHA.
    return {
      sha,
      checksum: createHash('sha256').update(body).digest('hex'),
      cached: Number(age) > 0 || cache === 'HIT',
      dataGeneratedAt,
    };
  } catch {
    return {
      reason: signal.aborted ? 'public request timed out' : 'public request or body read failed',
    };
  }
}
