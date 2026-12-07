import { expect, fireEvent, userEvent, within } from 'storybook/test';
import './accessibility.stories.css';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { ProgrammePage } from './ProgrammePage';
import { InteractivePreview } from './StoryPreview';
import { busyCatalogue } from '../../lib/busy-catalogue';

const meta = {
  title: 'Pages/Programme',
  component: ProgrammePage,
  args: { catalogue: busyCatalogue },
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
          'Adopted After Dark design. Same page and progressive filters as the homepage; fictional mock JSON, fifty events per day.',
      },
    },
  },
} satisfies Meta<typeof ProgrammePage>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Default: Story = {};
export const Mobile: Story = { globals: { viewport: { value: 'iphone12', isRotated: false } } };
export const Tablet: Story = { globals: { viewport: { value: 'ipad', isRotated: false } } };
export const Empty: Story = { args: { catalogue: { ...busyCatalogue, events: [] } } };
export const LongContent: Story = {
  args: {
    catalogue: {
      ...busyCatalogue,
      events: [
        {
          ...busyCatalogue.events[0]!,
          name: 'The Extraordinary Orchestra of Very Long Nights and Even Longer Goodbyes',
          venue: 'An unusually long venue name in Berlin, Kreuzberg',
        },
      ],
    },
  },
};

export const TextSpacing: Story = {
  decorators: [
    (Story) => (
      <div className="wg-spacing-test">
        <Story />
      </div>
    ),
  ],
  play: async ({ canvasElement }) => {
    expect(canvasElement.scrollWidth).toBeLessThanOrEqual(document.documentElement.clientWidth);
  },
};
export const DoubledText: Story = {
  beforeEach: () => {
    const previous = document.documentElement.style.fontSize;
    document.documentElement.style.fontSize = '200%';
    return () => {
      document.documentElement.style.fontSize = previous;
    };
  },
  play: async ({ canvasElement }) => {
    expect(canvasElement.scrollWidth).toBeLessThanOrEqual(document.documentElement.clientWidth);
  },
};
export const FilterRecovery: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('radio', { name: 'Today' }));
    await expect(canvas.getByRole('status')).toHaveTextContent('50 events');
    await userEvent.click(canvas.getByRole('radio', { name: 'Comedy' }));
    await expect(canvas.getByRole('status')).toHaveTextContent('9 events');
    await userEvent.click(canvas.getByRole('button', { name: 'Choose date' }));
    const date = canvas.getByLabelText('Specific date');
    // Native date typing is platform-specific; dispatch its public change event.
    fireEvent.change(date, { target: { value: '2026-11-05' } });
    await expect(canvas.getByRole('status')).toHaveTextContent('0 events');
    await userEvent.click(canvas.getByRole('button', { name: 'Show all events' }));
    await expect(canvas.getByRole('status')).toHaveTextContent('150 events');
  },
};
