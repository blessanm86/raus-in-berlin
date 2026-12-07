import { appendFileSync, readFileSync, unlinkSync } from 'node:fs';

const { GITHUB_WORKSPACE, VALUES_PATH, REQUIRED_KEYS, OPTIONAL_KEYS, GITHUB_OUTPUT } = process.env;
const path = `${GITHUB_WORKSPACE}${VALUES_PATH}`;
const data = readFileSync(path, 'utf8');
unlinkSync(path);

const required = REQUIRED_KEYS.split(' ').filter(Boolean);
const requested = new Set([...required, ...OPTIONAL_KEYS.split(' ').filter(Boolean)]);
// This value is a non-secret switch. Masking a literal `true` or `false`
// here would also mask the collector's unrelated boolean job outputs.
const flags = new Set(['COLLECTOR_STORAGE_RETENTION_ENABLED']);
const values = Object.create(null);
// The pinned action writes KEY='value' with no escaping. These CI values must be
// single line. Treat the file as data; sourcing it would execute shell syntax.
for (const line of data ? data.split('\n') : []) {
  const match = /^([A-Z][A-Z0-9_]*)='([^\r\n]*)'$/.exec(line);
  if (!match) throw new Error('Infisical CI values must use the single-line export format');
  const [, key, value] = match;
  if (requested.has(key)) values[key] = value;
}
for (const key of required) {
  if (!values[key]?.trim()) throw new Error(`Required Infisical value ${key} is missing or empty`);
}
for (const key of flags) {
  if (Object.hasOwn(values, key)) values[key] = values[key] === 'true' ? 'true' : 'false';
}
const json = JSON.stringify(values);
const secrets = Object.keys(values).filter((key) => !flags.has(key));
for (const value of [...secrets.map((key) => values[key]), ...(secrets.length ? [json] : [])]) {
  if (value) process.stdout.write(`::add-mask::${value.replaceAll('%', '%25')}\n`);
}
appendFileSync(GITHUB_OUTPUT, `values=${json}\n`);
