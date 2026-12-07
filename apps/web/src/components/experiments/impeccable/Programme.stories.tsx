import { useEffect, useRef } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { Programme } from './Programme';
import { impeccableCatalogue } from '../../../lib/impeccable-catalogue';
import { mountProgramme } from '../../../lib/programme-filters';

const meta = {
  tags: ['!test', 'design-experiment'],
  title: 'Design Experiments/Impeccable/Programme',
  component: Programme,
  args: { catalogue: impeccableCatalogue },
  parameters: { a11y: { test: 'todo' }, layout: 'fullscreen' },
  decorators: [
    (Story) => {
      const root = useRef<HTMLDivElement>(null);
      useEffect(() => {
        const programme = root.current?.querySelector<HTMLElement>('[data-programme]');
        if (programme) return mountProgramme(programme);
        return undefined;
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
