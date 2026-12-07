import { useEffect, useRef, type ReactNode } from 'react';
import { mountProgramme } from '../../lib/programme-filters';
import { ProgrammeTheme } from './ProgrammeTheme';

/** Legacy fixture pages use this controller. Production uses LiveProgrammeFilters; built-browser checks cover that composition. */
export function InteractivePreview({ children }: { children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const programme = root.current?.querySelector<HTMLElement>('[data-programme]');
    return programme ? mountProgramme(programme) : undefined;
  }, []);
  return <div ref={root}>{children}</div>;
}
export function ComponentPreview({
  children,
  paper = false,
}: {
  children: ReactNode;
  paper?: boolean;
}) {
  return (
    <ProgrammeTheme referenceDate="2026-10-30">
      <div className="wg-shell" style={{ paddingTop: 32, paddingBottom: 32 }}>
        {paper ? (
          <div className="wg-days" style={{ padding: 24 }}>
            {children}
          </div>
        ) : (
          children
        )}
      </div>
    </ProgrammeTheme>
  );
}
