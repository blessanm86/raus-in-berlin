import type { Meta, StoryObj } from '@storybook/react-vite';
import { TicketTheme } from '../TicketTheme';
import { TicketHero } from './TicketHero';

const meta = {
  tags: ['!test', 'design-experiment', 'autodocs'],
  title: 'Design Experiments/Ticket Wall/Components/Hero',
  parameters: { a11y: { test: 'todo' } },
  component: TicketHero,
  args: {
    eyebrow: 'FRIDAY, 30 OCTOBER',
    title: 'YOUR NEXT\nGOOD NIGHT.',
    description: 'Your city. Your scene. Your next ticket out of the ordinary.',
  },
  decorators: [
    (Story) => (
      <TicketTheme>
        <div className="mx-auto max-w-[1600px] px-[22px] min-[701px]:px-9 min-[1101px]:px-16">
          <Story />
        </div>
      </TicketTheme>
    ),
  ],
} satisfies Meta<typeof TicketHero>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Baseline: Story = {};
export const Mobile: Story = { globals: { viewport: { value: 'iphone12', isRotated: false } } };
