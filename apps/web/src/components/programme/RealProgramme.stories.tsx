import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, within } from 'storybook/test';
import { ProgrammePage } from './ProgrammePage';
import { InteractivePreview } from './StoryPreview';
import snapshot from '../../../tests/fixtures/astra-public-2026-11-09.json';
import { snapshotToCatalogue } from '../../lib/public-events';

const catalogue = snapshotToCatalogue(snapshot, '2026-11-11T12:00:00.000Z');
const meta = {
  title: 'Pages/Real programme',
  component: ProgrammePage,
  args: { catalogue },
  decorators: [
    (Story) => (
      <InteractivePreview>
        <Story />
      </InteractivePreview>
    ),
  ],
  parameters: {
    docs: {
      description: {
        component:
          'Retained official public snapshot, frozen at 11 November. Additional stories are explicitly synthetic display edge cases, not updated source facts.',
      },
    },
  },
} satisfies Meta<typeof ProgrammePage>;
export default meta;
type Story = StoryObj<typeof meta>;
export const RetainedOfficialSnapshot: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    expect(canvasElement.querySelectorAll('.wg-event-details')).toHaveLength(0);
    expect(canvas.queryByText('Event details')).not.toBeInTheDocument();
    expect(canvas.queryByText('Status N/A')).not.toBeInTheDocument();
    expect(
      [...canvasElement.querySelectorAll('.wg-event-genre')].every((e) => e.textContent !== 'N/A'),
    ).toBe(true);
    await userEvent.click(canvas.getByRole('radio', { name: 'Unclassified' }));
    expect(canvasElement.querySelectorAll('.wg-event:not([hidden]) .wg-event-genre')).toHaveLength(
      0,
    );
  },
};
export const TagAndDateRecovery: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('radio', { name: 'Club night' }));
    await expect(canvas.getByRole('status')).toHaveTextContent('1 event');
    await userEvent.click(canvas.getByRole('radio', { name: 'Today' }));
    await expect(canvas.getByRole('status')).toHaveTextContent('0 events');
    await userEvent.click(canvas.getByRole('button', { name: 'Show all events' }));
    await expect(canvas.getByRole('status')).toHaveTextContent('49 events');
    await userEvent.click(canvas.getByRole('radio', { name: 'Unclassified' }));
    await expect(canvas.getByRole('status')).toHaveTextContent('4 events');
  },
};
export const GenuineEmpty: Story = {
  args: { catalogue: { ...catalogue, events: [], filterOptions: [] } },
};
export const StaleAndDegraded: Story = {
  args: {
    catalogue: {
      ...catalogue,
      publication: {
        ...catalogue.publication!,
        stale: true,
        covered: 0,
        coverage: catalogue.publication!.coverage.map((c) => ({
          ...c,
          status: 'Source check failed',
        })),
      },
    },
  },
};
export const SyntheticStatusAndNotices: Story = {
  args: {
    catalogue: {
      ...catalogue,
      events: [
        {
          ...catalogue.events[0]!,
          id: 'event:synthetic-cancelled',
          name: 'Synthetic cancelled display case',
          statusLabels: ['Cancelled', 'Sold out'],
          notices: ['Cancelled. Please contact the venue about refunds.'],
          ticketUrls: ['https://example.org/tickets'],
        },
        {
          ...catalogue.events[0]!,
          id: 'event:synthetic-date-only',
          name: 'Synthetic date-only display case',
          timeLabel: 'N/A',
          timeDateTime: null,
          statusLabels: ['Postponed'],
        },
        {
          ...catalogue.events[0]!,
          id: 'event:synthetic-ambiguous',
          name: 'Synthetic DST display case',
          timeLabel: '02:30 · DST ambiguous',
          timeDateTime: null,
          statusLabels: ['Rescheduled'],
        },
        {
          ...catalogue.events[0]!,
          id: 'event:synthetic-multitag',
          name: 'Synthetic multiple-tag display case',
          tags: ['type:concert', 'genre:rock'],
          genre: 'Concert · Rock',
        },
      ],
      filterOptions: [
        { value: 'type:concert', label: 'Concert' },
        { value: 'genre:rock', label: 'Rock' },
      ],
      notices: [
        {
          id: 'event:synthetic-notice',
          name: 'Synthetic undated update',
          venue: 'Venue N/A',
          text: ['New date to be announced. <script>literal source text</script>'],
          links: [{ url: 'https://example.org/', label: 'Venue source' }],
        },
      ],
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    expect(canvas.getByText('N/A')).toBeVisible();
    expect(canvas.getByText('Cancelled · Sold out')).toBeVisible();
    expect(canvas.getByText('Postponed')).toBeVisible();
    expect(canvas.queryByRole('link', { name: 'Tickets' })).not.toBeInTheDocument();
    expect(canvas.getByText('02:30 · DST ambiguous')).toBeVisible();
    expect(
      canvas.getByText('New date to be announced. <script>literal source text</script>'),
    ).toBeVisible();
    await userEvent.click(canvas.getByRole('radio', { name: 'Rock' }));
    await expect(canvas.getByRole('status')).toHaveTextContent('1 event');
    await userEvent.click(canvas.getByRole('radio', { name: 'Concert' }));
    await expect(canvas.getByRole('status')).toHaveTextContent('4 events');
  },
};
