import type { Meta, StoryObj } from '@storybook/react-vite';
import { TicketTheme } from '../TicketTheme';
import { SiteHeader } from './SiteHeader';
import { SiteFooter } from './SiteFooter';

const meta = {
  tags: ['!test', 'design-experiment'],
  title: 'Design Experiments/Ticket Wall/Components/Layout',
  parameters: { a11y: { test: 'todo' } },
  component: SiteHeader,
  decorators: [
    (Story) => (
      <TicketTheme>
        <div className="px-[22px] min-[701px]:px-9">
          <Story />
        </div>
      </TicketTheme>
    ),
  ],
} satisfies Meta<typeof SiteHeader>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Header: Story = {};
export const Footer: Story = { render: () => <SiteFooter /> };
