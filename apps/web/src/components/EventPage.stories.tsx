import type { Meta, StoryObj } from '@storybook/react-vite';
import { loadMockEvents } from '../lib/load-mock-events';
import { EventPage } from './EventPage';

const catalogue = loadMockEvents();
const meta = {
  tags: ['!test', 'design-experiment', 'autodocs'],
  title: 'Design Experiments/Ticket Wall/Page',
  component: EventPage,
  args: { catalogue },
  parameters: {
    a11y: { test: 'todo' },
    layout: 'fullscreen',
    docs: {
      description: {
        component:
          'The same presentation components Astro renders into the static site. Eight mock events from JSON; filtering and live snapshot integration are deferred.',
      },
    },
  },
} satisfies Meta<typeof EventPage>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Baseline: Story = {};
export const Mobile: Story = { globals: { viewport: { value: 'iphone12', isRotated: false } } };
export const Tablet: Story = { globals: { viewport: { value: 'ipad', isRotated: false } } };
export const Empty: Story = { args: { catalogue: { ...catalogue, events: [] } } };
