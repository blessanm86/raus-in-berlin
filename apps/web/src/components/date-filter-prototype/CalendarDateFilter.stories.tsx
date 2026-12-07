import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, within, waitFor } from 'storybook/test';
import { CalendarFilterPreview } from './CalendarFilterPreview';
import '../programme/accessibility.stories.css';

const meta = {
  title: 'Components/Date filter prototype',
  component: CalendarFilterPreview,
  parameters: {
    docs: {
      description: {
        component:
          'MIT community date-range-picker composition adapted to Base UI and DayPicker 10: calendar selection, selected-range summary, upcoming presets, draft Apply/Cancel. No date comparisons or arbitrary six-month cap. Berlin demo today: 8 November 2026; fictional listings 8–10 November. Storybook only.',
      },
    },
  },
} satisfies Meta<typeof CalendarFilterPreview>;
export default meta;
type Story = StoryObj<typeof meta>;
async function open(canvasElement: HTMLElement, name = 'Choose dates') {
  const canvas = within(canvasElement);
  await userEvent.click(await canvas.findByRole('button', { name }));
  const popup = await canvas.findByRole('dialog', { name: 'Choose dates' });
  return { canvas, popup, picker: within(popup) };
}
export const Closed: Story = {};
export const Open: Story = {
  play: async ({ canvasElement }) => {
    const { popup, picker } = await open(canvasElement);
    expect(picker.getByRole('button', { name: /^7 Nov 2026/ })).toBeDisabled();
    expect(picker.getByRole('button', { name: /^8 Nov 2026/ })).toBeEnabled();
    expect(popup.scrollWidth).toBeLessThanOrEqual(popup.clientWidth);
  },
};
export const RangeAndClear: Story = {
  play: async ({ canvasElement }) => {
    const { canvas, picker } = await open(canvasElement);
    await userEvent.click(picker.getByRole('button', { name: /^8 Nov 2026/ }));
    await userEvent.click(picker.getByRole('button', { name: /^9 Nov 2026/ }));
    expect(canvas.getByRole('status', { name: 'Matching events' })).toHaveTextContent('150 events');
    await userEvent.click(picker.getByRole('button', { name: 'Apply dates' }));
    await waitFor(() => expect(canvas.queryByRole('dialog')).not.toBeInTheDocument());
    expect(canvas.getByRole('status', { name: 'Matching events' })).toHaveTextContent('100 events');
    await waitFor(() =>
      expect(canvas.getByRole('button', { name: '8 Nov – 9 Nov' })).toHaveFocus(),
    );
    await userEvent.click(canvas.getByRole('button', { name: 'Clear date filter' }));
    expect(canvas.getByRole('status', { name: 'Matching events' })).toHaveTextContent('150 events');
  },
};
export const ShortcutAndEdit: Story = {
  play: async ({ canvasElement }) => {
    const { canvas, picker } = await open(canvasElement);
    await userEvent.click(picker.getByRole('button', { name: 'Today' }));
    expect(canvas.getByRole('status', { name: 'Matching events' })).toHaveTextContent('150 events');
    await userEvent.click(picker.getByRole('button', { name: 'Apply dates' }));
    expect(canvas.getByRole('status', { name: 'Matching events' })).toHaveTextContent('50 events');
    const reopened = await open(canvasElement, 'Today');
    await userEvent.click(reopened.picker.getByRole('button', { name: 'Next 7 days' }));
    await userEvent.click(reopened.picker.getByRole('button', { name: 'Apply dates' }));
    expect(canvas.getByRole('status', { name: 'Matching events' })).toHaveTextContent('150 events');
  },
};
export const SameDay: Story = {
  play: async ({ canvasElement }) => {
    const { canvas, picker } = await open(canvasElement);
    await userEvent.click(picker.getByRole('button', { name: /^10 Nov 2026/ }));
    await userEvent.click(picker.getByRole('button', { name: 'Apply dates' }));
    expect(canvas.getByRole('status', { name: 'Matching events' })).toHaveTextContent('50 events');
  },
};
export const DraftAndEscape: Story = {
  play: async ({ canvasElement }) => {
    const { canvas, picker } = await open(canvasElement);
    await userEvent.click(picker.getByRole('button', { name: /^9 Nov 2026/ }));
    await userEvent.click(picker.getByRole('button', { name: /^10 Nov 2026/ }));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(canvas.queryByRole('dialog')).not.toBeInTheDocument());
    expect(canvas.getByRole('status', { name: 'Matching events' })).toHaveTextContent('150 events');
    await waitFor(() => expect(canvas.getByRole('button', { name: 'Choose dates' })).toHaveFocus());
  },
};
export const FutureDateNavigation: Story = {
  play: async ({ canvasElement }) => {
    const { canvas, picker } = await open(canvasElement);
    await userEvent.selectOptions(
      picker.getAllByRole('combobox', { name: 'Choose the Year' })[0]!,
      '2030',
    );
    // Narrow layouts show one month, so December must be selected explicitly.
    await userEvent.selectOptions(
      picker.getAllByRole('combobox', { name: 'Choose the Month' })[0]!,
      '11',
    );
    await userEvent.click(picker.getByRole('button', { name: /^28 Dec 2030/ }));
    await userEvent.click(picker.getByRole('button', { name: 'Apply dates' }));
    expect(canvas.getByRole('status', { name: 'Matching events' })).toHaveTextContent('0 events');
    expect(canvas.getByRole('button', { name: '28 Dec 2030' })).toBeVisible();
  },
};
export const ChooseDatesBeforeApplying: Story = {
  play: async ({ canvasElement }) => {
    const { picker } = await open(canvasElement);
    expect(picker.getByRole('button', { name: 'Apply dates' })).toBeDisabled();
    expect(picker.queryByLabelText('From')).not.toBeInTheDocument();
    expect(picker.queryByLabelText('To')).not.toBeInTheDocument();
    expect(picker.queryByText(/Berlin dates, both included/)).not.toBeInTheDocument();
    await userEvent.click(picker.getByRole('button', { name: 'Today' }));
    expect(picker.getByRole('button', { name: 'Apply dates' })).toBeEnabled();
  },
};
export const OutsideDismissalAndKeyboard: Story = {
  play: async ({ canvasElement }) => {
    const { canvas, picker } = await open(canvasElement);
    await userEvent.click(picker.getByRole('button', { name: 'Tomorrow' }));
    await userEvent.click(picker.getByRole('button', { name: 'Cancel' }));
    expect(canvas.getByRole('status', { name: 'Matching events' })).toHaveTextContent('150 events');
    await open(canvasElement);
    await userEvent.click(canvas.getByRole('heading', { name: 'Good nights. Zero excuses.' }));
    await waitFor(() => expect(canvas.queryByRole('dialog')).not.toBeInTheDocument());
  },
};
export const Mobile: Story = {
  ...Open,
  globals: { viewport: { value: 'iphone12', isRotated: false } },
};
export const TextSpacing: Story = {
  ...Open,
  decorators: [
    (Story) => (
      <div className="wg-spacing-test">
        <Story />
      </div>
    ),
  ],
};
export const DoubledText: Story = {
  ...Open,
  beforeEach: () => {
    const previous = document.documentElement.style.fontSize;
    document.documentElement.style.fontSize = '200%';
    return () => {
      document.documentElement.style.fontSize = previous;
    };
  },
};
