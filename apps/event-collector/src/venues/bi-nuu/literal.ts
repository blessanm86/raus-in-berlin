import { SourceError } from '../../sources/transport.js';
export function fail(code: string): never {
  throw new SourceError('policy', code);
}
/** A bounded data-only literal reader; never executes the Svelte bootstrap or repairs arbitrary JS. */
export function literal(text: string, start: number): unknown {
  let at = start,
    nodes = 0;
  const ws = () => {
    while (/\s/.test(text[at] ?? '') && at < text.length) at++;
  };
  const string = () => {
    const begin = at++;
    while (at < text.length) {
      if (text[at] === '\\') {
        at += 2;
        continue;
      }
      if (text[at++] === '"') {
        try {
          return JSON.parse(text.slice(begin, at)) as string;
        } catch {
          return fail('invalid-hydration-string');
        }
      }
    }
    return fail('unclosed-hydration-string');
  };
  function read(depth: number): unknown {
    ws();
    if (depth > 64 || ++nodes > 50000) fail('hydration-value-limit');
    const c = text[at];
    if (c === '"') return string();
    if (c === '[') {
      at++;
      const result: unknown[] = [];
      ws();
      if (text[at] === ']') {
        at++;
        return result;
      }
      while (true) {
        result.push(read(depth + 1));
        ws();
        const next = text[at++];
        if (next === ']') return result;
        if (next !== ',') fail('invalid-hydration-array');
      }
    }
    if (c === '{') {
      at++;
      const result: Record<string, unknown> = Object.create(null);
      ws();
      if (text[at] === '}') {
        at++;
        return result;
      }
      while (true) {
        ws();
        let key: string;
        if (text[at] === '"') key = string();
        else {
          const m = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(text.slice(at));
          if (!m) fail('invalid-hydration-key');
          key = m[0];
          at += key.length;
        }
        if (['__proto__', 'constructor', 'prototype'].includes(key) || Object.hasOwn(result, key))
          fail('unsafe-hydration-key');
        ws();
        if (text[at++] !== ':') fail('invalid-hydration-object');
        result[key] = read(depth + 1);
        ws();
        const next = text[at++];
        if (next === '}') return result;
        if (next !== ',') fail('invalid-hydration-object');
      }
    }
    for (const [token, value] of [
      ['null', null],
      ['true', true],
      ['false', false],
    ] as const)
      if (text.startsWith(token, at)) {
        at += token.length;
        return value;
      }
    const number = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(at));
    if (number) {
      at += number[0].length;
      const value = Number(number[0]);
      if (!Number.isFinite(value)) fail('invalid-hydration-number');
      return value;
    }
    return fail('unsupported-hydration-expression');
  }
  const value = read(0);
  ws();
  if (
    !text.slice(at).startsWith(',') ||
    !/^,\s*form:\s*null,\s*error:\s*null\s*\}\);/.test(text.slice(at))
  )
    fail('unexpected-hydration-tail');
  return value;
}
