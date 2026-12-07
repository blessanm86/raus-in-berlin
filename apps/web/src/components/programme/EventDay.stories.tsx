import type { Meta, StoryObj } from '@storybook/react-vite';
import { EventDay } from './EventDay';
import { ComponentPreview } from './StoryPreview';
import { busyCatalogue } from '../../lib/busy-catalogue';

const meta = {
  title: 'Components/Event day',
  component: EventDay,
  args: {
    day: '2026-10-30',
    events: busyCatalogue.events.filter((event) => event.startsAt.startsWith('2026-10-30')),
  },
  decorators: [
    (Story) => (
      <ComponentPreview>
        <div className="wg-days">
          <Story />
        </div>
      </ComponentPreview>
    ),
  ],
  parameters: {
    docs: {
      description: {
        component:
          'Fifty-event group with a section-bounded sticky date. The complete page demonstrates the next day replacing it.',
      },
    },
  },
} satisfies Meta<typeof EventDay>;
export default meta;
type Story = StoryObj<typeof meta>;
export const FiftyEvents: Story = {};
export const SingleEvent: Story = { args: { events: busyCatalogue.events.slice(0, 1) } };
export const Mobile: Story = { globals: { viewport: { value: 'iphone12', isRotated: false } } };
