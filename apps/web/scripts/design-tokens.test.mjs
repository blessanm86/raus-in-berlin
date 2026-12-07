import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { tokens, css, resolve } from './build-tokens.mjs';
const root = new URL('../', import.meta.url);
const luminance = (hex) => {
  const channels = hex
    .slice(1)
    .match(/../g)
    .map((channel) => parseInt(channel, 16) / 255)
    .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
};
const contrast = (a, b) =>
  (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);
const textPairs = [
  ['text-primary', 'surface-page'],
  ['text-primary', 'surface-filters'],
  ['text-primary', 'surface-control'],
  ['text-primary', 'surface-control-hover'],
  ['text-secondary', 'surface-page'],
  ['text-accent', 'surface-page'],
  ['text-brand', 'surface-page'],
  ['text-result', 'surface-page'],
  ['text-list-primary', 'surface-list'],
  ['text-list-secondary', 'surface-list'],
  ['text-time', 'surface-time'],
  ['text-selected', 'surface-period-selected'],
  ['text-selected', 'surface-period-selected-hover'],
  ['text-selected', 'surface-genre-selected'],
  ['text-selected', 'surface-genre-selected-hover'],
  ['text-date', 'surface-date-first'],
  ['text-date', 'surface-date-second'],
  ['text-date', 'surface-date-third'],
  ['text-selection', 'surface-selection'],
  ['text-date-control-hover', 'surface-date-control-hover'],
];
const uiPairs = [
  ['focus-ring', 'surface-page'],
  ['focus-ring', 'surface-filters'],
  ['focus-list', 'surface-list'],
  ['border-control', 'surface-control'],
  ['border-control', 'surface-filters'],
  ['border-date-control', 'surface-filters'],
];
for (const [theme, values] of Object.entries(tokens.themes)) {
  test(`${theme}: all text pairs meet WCAG AA normal-text 4.5:1`, () => {
    for (const [text, background] of textPairs) {
      const ratio = contrast(resolve(values[text]), resolve(values[background]));
      assert(ratio >= 4.5, `${theme} ${text}/${background}: ${ratio.toFixed(2)}:1`);
    }
  });
  test(`${theme}: focus and control boundaries meet 3:1`, () => {
    for (const [foreground, background] of uiPairs) {
      const ratio = contrast(resolve(values[foreground]), resolve(values[background]));
      assert(ratio >= 3, `${theme} ${foreground}/${background}: ${ratio.toFixed(2)}:1`);
    }
  });
}
test('theme contracts are complete and generated CSS is current', async () => {
  assert.deepEqual(Object.keys(tokens.themes.light).sort(), Object.keys(tokens.themes.dark).sort());
  for (const theme of Object.values(tokens.themes))
    for (const ref of Object.values(theme)) assert.match(resolve(ref), /^#[0-9a-f]{6}$/i);
  assert.equal(await readFile(new URL('src/styles/tokens.css', root), 'utf8'), css);
});
test('active components use semantic colours and typography, not raw values or primitives', async () => {
  const css = (await readFile(new URL('src/styles/programme.css', root), 'utf8')).replace(
    /@font-face\s*\{[^}]*\}/g,
    '',
  );
  assert.doesNotMatch(
    css,
    /#[\da-f]{3,8}\b|(?:rgb|hsl|oklch)\(|var\(--base-|font-size\s*:|font-family\s*:|font-weight\s*:\s*\d/i,
  );
  const files = await readdir(new URL('src/components/programme/', root));
  for (const file of files.filter((file) => file.endsWith('.tsx') && !file.includes('.stories.'))) {
    const source = await readFile(new URL(`src/components/programme/${file}`, root), 'utf8');
    assert.doesNotMatch(source, /#[\da-f]{3,8}\b|var\(--base-|fontSize\s*:\s*\d/, file);
  }
});
test('semantic typography includes all style attributes and rem sizes', () => {
  for (const role of Object.values(tokens.typography)) {
    for (const field of ['family', 'size', 'weight', 'leading', 'tracking'])
      assert(resolve(role[field]));
    assert.match(resolve(role.size), /rem$/);
    if (role.mobile) assert.match(resolve(role.mobile.size), /rem$/);
  }
});
