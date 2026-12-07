import type { Preview } from '@storybook/react-vite';
import { expect } from 'storybook/test';
import tokens from '../src/design/tokens.json';
import { INITIAL_VIEWPORTS } from 'storybook/viewport';
import '../src/styles/global.css';

const programmeViewports = {
  'programme-320': { name: 'Programme narrow', styles: { width: '320px', height: '900px' } },
  'programme-1280': { name: 'Programme wide', styles: { width: '1280px', height: '900px' } },
};

const preview: Preview = {
  globalTypes: {
    theme: {
      description: 'Programme colour theme',
      toolbar: {
        title: 'Theme',
        icon: 'paintbrush',
        items: ['dark', 'light', 'system'],
        dynamicTitle: true,
      },
    },
  },
  initialGlobals: { theme: 'dark' },
  decorators: [
    (Story, context) => (
      <div data-theme={context.globals.theme === 'system' ? undefined : context.globals.theme}>
        <Story />
      </div>
    ),
  ],
  beforeEach: async ({ globals, parameters }) => {
    // Vitest's browser viewport alone is overridden by the Storybook addon.
    // This independent expectation also catches a missing Storybook global.
    if (typeof globals.testViewportWidth === 'number') {
      const viewport = globals.viewport as { value?: string; isRotated?: boolean };
      expect(viewport?.value).toBeTruthy();
      const options = parameters.viewport.options;
      const styles = options[viewport.value!]?.styles;
      expect(styles).toBeDefined();
      const target = viewport.value!.startsWith('programme-')
        ? globals.testViewportWidth
        : Number.parseInt(viewport.isRotated ? styles.height : styles.width, 10);
      expect(window.innerWidth).toBe(target);
    }
  },
  afterEach: async ({ canvasElement, globals, title }) => {
    if (title.startsWith('Design Experiments/')) return;
    const root = canvasElement.querySelector<HTMLElement>('.wg-programme');
    expect(root).not.toBeNull();
    const mode =
      globals.theme === 'light' ||
      (globals.theme === 'system' && matchMedia('(prefers-color-scheme: light)').matches)
        ? 'light'
        : 'dark';
    const ref = tokens.themes[mode]['surface-page'].split(
      '.',
    )[1] as keyof typeof tokens.primitives.color;
    const expected = tokens.primitives.color[ref];
    // Proves that both theme projects really apply their intended mapping.
    expect(getComputedStyle(root!).getPropertyValue('--color-surface-page').trim()).toBe(expected);
    // A component's explicit mode must override its surrounding Storybook theme.
    const previous = root!.getAttribute('data-theme');
    try {
      for (const explicit of ['light', 'dark'] as const) {
        root!.dataset.theme = explicit;
        const key = tokens.themes[explicit]['surface-page'].split(
          '.',
        )[1] as keyof typeof tokens.primitives.color;
        expect(getComputedStyle(root!).getPropertyValue('--color-surface-page').trim()).toBe(
          tokens.primitives.color[key],
        );
      }
    } finally {
      if (previous === null) root!.removeAttribute('data-theme');
      else root!.setAttribute('data-theme', previous);
    }
  },
  parameters: {
    layout: 'fullscreen',
    viewport: { options: { ...INITIAL_VIEWPORTS, ...programmeViewports } },
    backgrounds: {
      options: {
        dark: { name: 'After Dark', value: '#191917' },
        paper: { name: 'Ticket paper', value: '#f0e9df' },
      },
    },
    options: { storySort: { order: ['Foundations', 'Components', 'Pages', 'Design Experiments'] } },
    a11y: {
      test: 'error',
      options: { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
    },
  },
};

export default preview;
