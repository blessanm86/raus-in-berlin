// Offline, optional authoring tool. Reuses the approved wordmark/punchline and tokens.
// Run with the pinned workspace Node after pnpm install; ordinary builds use the PNG.
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
const app = new URL('../', import.meta.url);
const font = async (path) =>
  (await readFile(new URL(`node_modules/${path}`, app))).toString('base64');
const body = await font('@fontsource-variable/figtree/files/figtree-latin-wght-normal.woff2');
const tokens = await readFile(new URL('src/styles/tokens.css', app), 'utf8');
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: 1200, height: 630 },
    deviceScaleFactor: 1,
    colorScheme: 'dark',
  });
  await page.setContent(`<style>
    @font-face { font-family:'Figtree Variable';font-weight:300 900;src:url(data:font/woff2;base64,${body}) format('woff2'); }
    ${tokens}
    * { box-sizing:border-box; } body { margin:0; }
    .wg-programme { width:1200px;height:630px;padding:72px;background:var(--color-surface-page);color:var(--color-text-primary);font-family:'Figtree Variable',sans-serif;display:flex;flex-direction:column;justify-content:space-between; }
    header { display:flex;align-items:center;justify-content:space-between;gap:64px; }
    .wordmark { font-size:96px;font-weight:850;letter-spacing:-.035em;line-height:.9; }
    .wordmark span { color:var(--color-text-brand); }
    h1 { font-size:58px;line-height:1.15;font-weight:600;letter-spacing:-.025em;text-align:right;margin:0; }
    footer { border-top:2px solid var(--color-border-accent);padding-top:28px;display:flex;justify-content:space-between;font-size:26px; }
    footer span { color:var(--color-text-secondary); }
  </style><div class="wg-programme" data-theme="dark"><header><div class="wordmark">raus<span> in</span><br>berlin</div><h1>Make plans.<br>Go out.</h1></header><footer>Events in Berlin<span>rausinberlin.de</span></footer></div>`);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: new URL('public/social-card.png', app).pathname });
} finally {
  await browser.close();
}
