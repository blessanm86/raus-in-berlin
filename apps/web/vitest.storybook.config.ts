import { defineConfig } from 'vitest/config';
import { playwright } from '@vitest/browser-playwright';
import { storybookTest } from '@storybook/addon-vitest/vitest-plugin';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('.', import.meta.url));
export default defineConfig({
  test: {
    // Storybook requires per-project globals to preserve each intended viewport.
    maxWorkers: 1,
    projects: ['dark', 'light'].flatMap((theme) =>
      [1280, 320].map((width) => ({
        root,
        // Pin lazy story dependencies before the browser starts; a late optimizer
        // reload aborts Vitest's in-flight page instead of testing its assertions.
        optimizeDeps: {
          include: [
            'react/jsx-dev-runtime',
            '@base-ui/react/checkbox',
            '@base-ui/react/popover',
            '@daypicker/react',
            '@rsql/parser',
            'storybook/viewport',
            '@raus-in-berlin/events > zod',
          ],
        },
        plugins: [
          storybookTest({
            configDir: `${root}.storybook`,
            initialGlobals: {
              theme,
              viewport: { value: `programme-${width}`, isRotated: false },
              testViewportWidth: width,
            },
            tags: { exclude: ['design-experiment'] },
          }),
        ],
        test: {
          name: `storybook-${theme}-${width}`,
          browser: {
            enabled: true,
            provider: playwright({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } }),
            headless: true,
            instances: [{ browser: 'chromium', viewport: { width, height: 900 } }],
          },
          testTimeout: 30000,
        },
      })),
    ),
  },
});
