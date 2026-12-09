import type { Meta, StoryObj } from '@storybook/react-vite';
import { statusTimeZone } from '../../../lib/status-bulletin';
import { StatusPage } from './StatusPage';
import { statusFixture } from './fixtures';

const meta = {
  title: 'Design Experiments/Collection Status',
  component: StatusPage,
  tags: ['!test', 'design-experiment'],
  args: { bulletin: statusFixture('healthy'), timeZone: statusTimeZone, fixture: true },
  argTypes: { theme: { control: false }, bulletin: { control: false } },
  render: (args, { globals }) => (
    <StatusPage {...args} theme={globals.theme === 'system' ? undefined : globals.theme} />
  ),
} satisfies Meta<typeof StatusPage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const BulletinAllHealthy: Story = {};
export const BulletinFirstRun: Story = { args: { bulletin: statusFixture('first-run') } };
export const BulletinVenueFailed: Story = { args: { bulletin: statusFixture('venue-failed') } };
export const BulletinMissedRun: Story = { args: { bulletin: statusFixture('missed') } };
export const BulletinNewVenue: Story = { args: { bulletin: statusFixture('new-venue') } };
export const BulletinCountDrop: Story = { args: { bulletin: statusFixture('count-drop') } };
export const BulletinRunFailed: Story = { args: { bulletin: statusFixture('run-failed') } };
export const BulletinUnavailable: Story = { args: { bulletin: statusFixture('unavailable') } };
