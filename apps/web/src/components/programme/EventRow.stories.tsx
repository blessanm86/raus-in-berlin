import type { Meta, StoryObj } from '@storybook/react-vite';
import { EventRow } from './EventRow';
import { ComponentPreview } from './StoryPreview';
import { busyCatalogue } from '../../lib/busy-catalogue';

const meta = {
  title: 'Components/Event row',
  component: EventRow,
  args: { event: busyCatalogue.events[0]! },
  decorators: [
    (Story) => (
      <ComponentPreview paper>
        <ul className="wg-event-list">
          <Story />
        </ul>
      </ComponentPreview>
    ),
  ],
} satisfies Meta<typeof EventRow>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Default: Story = {};
export const LongContent: Story = {
  args: {
    event: {
      ...busyCatalogue.events[0]!,
      name: 'The Extraordinary Orchestra of Very Long Nights and Even Longer Goodbyes',
      venue: 'An unusually long venue name in Berlin, Kreuzberg',
    },
  },
};
export const Mobile: Story = { globals: { viewport: { value: 'iphone12', isRotated: false } } };
