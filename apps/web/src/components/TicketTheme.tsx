import '../styles/ticket-wall.css';
import type { ReactNode } from 'react';

/** Shared theme boundary for the static page and isolated Storybook stories. */
export function TicketTheme({ children }: { children: ReactNode }) {
  return <div className="ticket-wall min-h-screen bg-paper text-ink">{children}</div>;
}
