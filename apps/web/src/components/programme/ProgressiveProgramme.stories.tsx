import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import { ProgressiveProgramme } from './ProgressiveProgramme';
import { ComponentPreview } from './StoryPreview';
import { usabilityEvents } from '../../lib/usability-fixture';

const events = usabilityEvents('2026-11-17');
const meta = {
  title: 'Components/Progressive programme',
  component: ProgressiveProgramme,
  args: { events, enhanced: true },
  decorators: [
    (Story) => (
      <ComponentPreview>
        <Story />
      </ComponentPreview>
    ),
  ],
  parameters: {
    docs: {
      description: {
        component:
          'Synthetic stress fixture: 75 / 50 / 3 events per day, long labels, missing time/type, uncertain time and lifecycle changes. Uses the production progressive renderer. Built-browser tests separately cover the complete production filters and page.',
      },
    },
  },
} satisfies Meta<typeof ProgressiveProgramme>;
export default meta;
type Story = StoryObj<typeof meta>;
export const DenseProgramme: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    expect(canvas.getByRole('progressbar', { name: 'Events revealed' })).toHaveAttribute(
      'value',
      '75',
    );
    expect(canvasElement.querySelectorAll('[data-event-id]')).toHaveLength(75);
    for (const label of [
      'N/A',
      'Cancelled',
      'Postponed',
      'Rescheduled',
      'Sold out',
      '02:30 · DST ambiguous',
    ])
      expect(canvas.getByText(label, { exact: true })).toBeVisible();
  },
};
export const SparseDay: Story = {
  args: { events: events.slice(-3) },
  play: async ({ canvasElement }) => {
    expect(canvasElement.querySelectorAll('[data-event-id]')).toHaveLength(3);
    expect(within(canvasElement).queryByRole('progressbar')).not.toBeInTheDocument();
  },
};
