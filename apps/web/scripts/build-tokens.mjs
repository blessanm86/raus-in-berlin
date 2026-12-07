import { readFile, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
const root = new URL('../', import.meta.url);
export const tokens = JSON.parse(await readFile(new URL('src/design/tokens.json', root), 'utf8'));
const variable = (ref) => `var(--base-${ref.replace('.', '-')})`;
export function resolve(ref) {
  const [group, name] = ref.split('.');
  const value = tokens.primitives[group]?.[name];
  assert(value, `Unknown primitive: ${ref}`);
  return value;
}
function theme(name) {
  return Object.entries(tokens.themes[name])
    .map(([role, ref]) => {
      resolve(ref);
      return `  --color-${role}: ${variable(ref)};`;
    })
    .join('\n');
}
const primitives = Object.entries(tokens.primitives)
  .flatMap(([group, values]) =>
    Object.entries(values).map(([name, value]) => `  --base-${group}-${name}: ${value};`),
  )
  .join('\n');
function typeRole(name, role) {
  for (const ref of [role.family, role.size, role.weight, role.leading, role.tracking])
    resolve(ref);
  return `  --type-${name}: ${variable(role.weight)} ${variable(role.size)}/${variable(role.leading)} ${variable(role.family)};\n  --type-${name}-tracking: ${variable(role.tracking)};`;
}
const typography = Object.entries(tokens.typography)
  .map(([name, role]) => typeRole(name, role))
  .join('\n');
const mobile = Object.entries(tokens.typography)
  .filter(([, role]) => role.mobile)
  .map(([name, role]) => typeRole(name, { ...role, ...role.mobile }))
  .join('\n');
export const css = `/* Generated from src/design/tokens.json. Run node scripts/build-tokens.mjs. */
.wg-programme {
${primitives}
${typography}
  --weight-emphasis: var(--base-font-weight-bold);
  --weight-display: var(--base-font-weight-regular);
${theme('dark')}
  color-scheme: dark;
}
@media (prefers-color-scheme: light) {
  .wg-programme:not([data-theme]) {
${theme('light')}
    color-scheme: light;
  }
}
[data-theme="dark"] .wg-programme:not([data-theme]), .wg-programme[data-theme="dark"] {
${theme('dark')}
  color-scheme: dark;
}
[data-theme="light"] .wg-programme:not([data-theme]), .wg-programme[data-theme="light"] {
${theme('light')}
  color-scheme: light;
}
@media (max-width: 650px) {
  .wg-programme {
${mobile}
  }
}
`;
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const destination = new URL('src/styles/tokens.css', root);
  if (process.argv.includes('--check'))
    assert.equal(
      await readFile(destination, 'utf8'),
      css,
      'Tokens CSS is stale; run node scripts/build-tokens.mjs',
    );
  else await writeFile(destination, css);
}
