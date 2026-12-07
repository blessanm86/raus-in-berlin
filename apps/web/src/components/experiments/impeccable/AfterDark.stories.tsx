import type { Meta, StoryObj } from '@storybook/react-vite';
import { useEffect, useRef } from 'react';
import { Programme } from './Programme';
import { impeccableCatalogue } from '../../../lib/impeccable-catalogue';
import { mountProgramme } from '../../../lib/programme-filters';
import '../../../styles/after-dark.css';

const meta = {
  tags: ['!test', 'design-experiment'],
  title: 'Design Experiments/After Dark/Programme',
  component: Programme,
  args: { catalogue: impeccableCatalogue, appearance: 'after-dark' },
  parameters: { a11y: { test: 'todo' }, layout: 'fullscreen' },
  decorators: [
    (Story) => {
      const root = useRef<HTMLDivElement>(null);
      useEffect(() => {
        const programme = root.current?.querySelector<HTMLElement>('[data-programme]');
        return programme ? mountProgramme(programme) : undefined;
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
export const Default: Story = {};
export const Mobile: Story = { globals: { viewport: { value: 'iphone12', isRotated: false } } };
export const Empty: Story = { args: { catalogue: { ...impeccableCatalogue, events: [] } } };
export const LongTitle: Story = {
  args: {
    catalogue: {
      ...impeccableCatalogue,
      events: [
        {
          ...impeccableCatalogue.events[0]!,
          name: 'The Extraordinary Orchestra of Very Long Nights and Even Longer Goodbyes',
          venue: 'An unusually long venue name in Berlin',
        },
      ],
    },
  },
};
