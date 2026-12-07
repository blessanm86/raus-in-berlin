import { useEffect, useRef } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { Programme } from './Programme';
import { busyCatalogue } from '../../../lib/busy-catalogue';
import { mountProgramme } from '../../../lib/programme-filters';
import '../../../styles/volume-refinement.css';

const meta = {
  tags: ['!test', 'design-experiment'],
  title: 'Design Experiments/Volume Refinement',
  component: Programme,
  args: { catalogue: busyCatalogue, appearance: 'after-dark-refined' },
  parameters: { a11y: { test: 'todo' }, layout: 'fullscreen' },
  decorators: [
    (Story) => {
      const root = useRef<HTMLDivElement>(null);
      useEffect(() => {
        const element = root.current?.querySelector<HTMLElement>('[data-programme]');
        return element ? mountProgramme(element) : undefined;
      }, []);
      return (
        <div ref={root}>
          <Story />
        </div>
      );
    },
  ],
} satisfies Meta<typeof Programme>;
export default meta;
type Story = StoryObj<typeof meta>;
export const AfterDark: Story = {};
export const AfterDarkMobile: Story = {
  globals: { viewport: { value: 'iphone12', isRotated: false } },
};
export const TicketWall: Story = { args: { appearance: 'ticket-wall-refined' } };
export const TicketWallMobile: Story = {
  args: { appearance: 'ticket-wall-refined' },
  globals: { viewport: { value: 'iphone12', isRotated: false } },
};
export const EmptyTickets: Story = {
  args: { appearance: 'ticket-wall-refined', catalogue: { ...busyCatalogue, events: [] } },
};
