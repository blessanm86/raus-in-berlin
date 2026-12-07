import { z } from 'zod';
import { fail, object, type NativeOccurrence } from './state.js';
/** Reviewed official client project/default database, not caller-supplied database access. */
export const BODY_DOCUMENT_ROOT =
  'https://firestore.googleapis.com/v1/projects/kessel-europe/databases/(default)/documents/';
export const CLIENT_DELEGATION = 'https://www.kesselhaus.net/main-es2015.0c48deda5d944adb0f8f.js';
export interface BodyDocument {
  url: string;
  name: string;
  id: string;
  language: 'de' | 'en';
  revision: string;
}
function coordinates(id: string, language: 'de' | 'en', revision: string): BodyDocument {
  // Native revisions are opaque published identifiers. Restrict each path segment; never guess one.
  if (
    !/^[A-Za-z0-9_-]{1,128}$/.test(id) ||
    !['de', 'en'].includes(language) ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(revision)
  )
    fail('invalid-body-document-pointer');
  const path = `books/events/pages/${id}/body:${language}/${revision}`;
  return {
    url: BODY_DOCUMENT_ROOT + path,
    name: 'projects/kessel-europe/databases/(default)/documents/' + path,
    id,
    language,
    revision,
  };
}
export function bodyDocument(row: NativeOccurrence): BodyDocument | null {
  const revision = row.copy.body?.[row.language];
  if (revision === undefined) return null;
  if (row.bodyPath !== `${row.prefix}/body:${row.language}/${revision}`)
    fail('inconsistent-body-document-pointer');
  return coordinates(row.id, row.language, revision);
}
/** Only typed JSON data. No SDK, auth, code evaluation, arbitrary endpoint or generic database client. */
export function decodeBodyDocument(
  bytes: Uint8Array,
  expected: BodyDocument,
): Record<string, unknown> {
  const bound = coordinates(expected.id, expected.language, expected.revision);
  if (expected.url !== bound.url || expected.name !== bound.name)
    fail('invalid-body-document-binding');
  if (bytes.byteLength > 5_000_000) fail('body-document-byte-limit');
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    fail('invalid-body-document-json');
  }
  const document = object(parsed);
  if (
    document.name !== expected.name ||
    BODY_DOCUMENT_ROOT +
      expected.name.slice('projects/kessel-europe/databases/(default)/documents/'.length) !==
      expected.url
  )
    fail('body-document-name-mismatch');
  if (
    Object.keys(document).some((k) => !['name', 'fields', 'createTime', 'updateTime'].includes(k))
  )
    fail('unexpected-body-document-envelope');
  for (const key of ['createTime', 'updateTime'])
    if (document[key] !== undefined && !z.iso.datetime().safeParse(document[key]).success)
      fail('invalid-body-document-timestamp');
  let nodes = 0;
  function fields(input: unknown, depth: number): Record<string, unknown> {
    const values = object(input);
    if (Object.keys(values).length > 10_000) fail('body-document-field-limit');
    return Object.fromEntries(Object.entries(values).map(([k, v]) => [k, value(v, depth + 1)]));
  }
  function value(input: unknown, depth: number): unknown {
    if (depth > 64 || ++nodes > 50_000) fail('body-document-value-limit');
    const wrapper = object(input),
      keys = Object.keys(wrapper);
    if (keys.length !== 1) fail('ambiguous-body-document-value');
    const key = keys[0]!,
      v = wrapper[key];
    if (key === 'nullValue' && v === null) return null;
    if (key === 'stringValue' && typeof v === 'string') return v;
    if (key === 'booleanValue' && typeof v === 'boolean') return v;
    if (
      key === 'integerValue' &&
      typeof v === 'string' &&
      /^-?\d+$/.test(v) &&
      Number.isSafeInteger(Number(v))
    )
      return Number(v);
    if (
      key === 'doubleValue' &&
      typeof v === 'number' &&
      Number.isFinite(v) &&
      (!Number.isInteger(v) || Number.isSafeInteger(v))
    )
      return v;
    if (key === 'timestampValue' && z.iso.datetime().safeParse(v).success) return v;
    if (key === 'mapValue') {
      const map = object(v);
      if (Object.keys(map).some((k) => k !== 'fields')) fail('invalid-body-document-map');
      return fields(map.fields ?? {}, depth + 1);
    }
    if (key === 'arrayValue') {
      const array = object(v);
      if (
        Object.keys(array).some((k) => k !== 'values') ||
        (array.values !== undefined && !Array.isArray(array.values))
      )
        fail('invalid-body-document-array');
      return ((array.values as unknown[] | undefined) ?? []).map((item) => value(item, depth + 1));
    }
    return fail('unsupported-body-document-value');
  }
  const decoded = fields(document.fields, 0);
  if (Object.keys(decoded).some((k) => !['content', '_saved_'].includes(k)))
    fail('unexpected-body-document-field');
  object(decoded.content);
  if (decoded._saved_ !== undefined && !z.iso.datetime().safeParse(decoded._saved_).success)
    fail('invalid-body-document-saved-time');
  return decoded;
}
