import type { Meta, StoryObj } from '@storybook/react-vite';
import { loadMockEvents } from '../../lib/load-mock-events';
import { TicketTheme } from '../TicketTheme';
import { EventCard } from './EventCard';

const events = loadMockEvents().events;
const meta = {
  tags: ['!test', 'design-experiment', 'autodocs'],
  title: 'Design Experiments/Ticket Wall/Components/Event card',
  parameters: { a11y: { test: 'todo' } },
  component: EventCard,
  decorators: [
    (Story) => (
      <TicketTheme>
        <div className="max-w-[404px] p-8">
          <Story />
        </div>
      </TicketTheme>
    ),
  ],
  args: { event: events[0]!, color: 0 },
  argTypes: { color: { control: 'select', options: [0, 1, 2, 3] } },
} satisfies Meta<typeof EventCard>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Butter: Story = {};
export const Rose: Story = { args: { event: events[1]!, color: 1 } };
export const Lavender: Story = { args: { event: events[2]!, color: 2 } };
export const Coral: Story = { args: { event: events[3]!, color: 3 } };
export const LongTitle: Story = {
  args: {
    event: {
      ...events[0]!,
      name: 'A very long event title for a small Berlin venue and an extraordinary night',
      venue: 'A venue with a particularly long name in Berlin-Kreuzberg',
    },
  },
};
