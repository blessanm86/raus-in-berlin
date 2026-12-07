import type { Meta, StoryObj } from '@storybook/react-vite';

function OriginalTemplate({ direction = 3 }: { direction?: number }) {
  return (
    <iframe
      title="Original Berlin events template"
      src={`./reference/index.html?v=${direction}`}
      style={{ width: '100%', height: '100vh', border: 0, display: 'block' }}
    />
  );
}

const meta = {
  tags: ['!test', 'design-experiment'],
  title: 'Design Experiments/Original template/Untouched source',
  component: OriginalTemplate,
  parameters: {
    a11y: { test: 'todo' },
    layout: 'fullscreen',
    docs: {
      description: {
        component:
          'Byte-for-byte copy from the original Site, including all six directions and its original JavaScript. This reference intentionally preserves existing quirks. No connection to the hosted Site is needed. The original uses browser localStorage for saves.',
      },
    },
  },
  args: { direction: 3 },
  argTypes: { direction: { control: 'select', options: [1, 2, 3, 4, 5, 6] } },
} satisfies Meta<typeof OriginalTemplate>;
export default meta;
type Story = StoryObj<typeof meta>;
export const TicketWall: Story = {};
export const StreetPosters: Story = { args: { direction: 1 } };
export const AcidPress: Story = { args: { direction: 2 } };
export const EveningEdition: Story = { args: { direction: 4 } };
export const DepartureBoard: Story = { args: { direction: 5 } };
export const SoundWaves: Story = { args: { direction: 6 } };
