import type { Meta, StoryObj } from '@storybook/react-vite';
import { StatusPage } from './StatusPage';

const meta = {
  title: 'Design Experiments/Collection Status',
  component: StatusPage,
  tags: ['!test', 'design-experiment'],
  args: { scenario: 'healthy' },
  argTypes: { theme: { control: false } },
  render: (args, { globals }) => (
    <StatusPage
      key={args.scenario}
      {...args}
      theme={globals.theme === 'system' ? undefined : globals.theme}
    />
  ),
} satisfies Meta<typeof StatusPage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const BulletinAllHealthy: Story = {};
export const BulletinVenueFailed: Story = { args: { scenario: 'venue-failed' } };
export const BulletinMissedSunday: Story = { args: { scenario: 'missed' } };
export const BulletinNewVenue: Story = { args: { scenario: 'new-venue' } };
export const BulletinCountDrop: Story = { args: { scenario: 'count-drop' } };
export const BulletinRunFailed: Story = { args: { scenario: 'run-failed' } };
