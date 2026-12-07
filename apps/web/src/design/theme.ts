import tokens from './tokens.json';
export type ProgrammeMode = 'dark' | 'light';
/** Build-time metadata uses the same semantic mapping as CSS. */
export const themeBackgrounds = Object.fromEntries(
  Object.entries(tokens.themes).map(([mode, roles]) => [
    mode,
    tokens.primitives.color[
      roles['surface-page'].split('.')[1] as keyof typeof tokens.primitives.color
    ],
  ]),
) as Record<ProgrammeMode, string>;
