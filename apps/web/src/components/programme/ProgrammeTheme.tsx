import type { ReactNode } from 'react';
import '../../styles/programme.css';

/** Presentation only: Astro renders this boundary without React hydration. */
export function ProgrammeTheme({
  children,
  referenceDate,
  theme,
  liveClock = false,
  generatedAt,
  renderedAt,
}: {
  children: ReactNode;
  referenceDate?: string;
  theme?: 'light' | 'dark';
  liveClock?: boolean;
  generatedAt?: string;
  renderedAt?: string;
}) {
  return (
    <div
      className="wg-programme"
      data-theme={theme}
      data-programme
      data-reference-date={referenceDate}
      data-live-clock={liveClock ? 'true' : undefined}
      data-generated-at={generatedAt}
      data-rendered-at={renderedAt}
    >
      {children}
    </div>
  );
}
