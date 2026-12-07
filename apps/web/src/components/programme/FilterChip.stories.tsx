import type { Meta, StoryObj } from '@storybook/react-vite';
import { FilterChip } from './FilterChip';
import { ComponentPreview } from './StoryPreview';

const meta = {
  title: 'Components/Filter chip',
  component: FilterChip,
  args: { name: 'genre', value: 'all', label: 'All genres' },
  decorators: [
    (Story) => (
      <ComponentPreview>
        <Story />
      </ComponentPreview>
    ),
  ],
} satisfies Meta<typeof FilterChip>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Default: Story = {};
export const Selected: Story = { args: { defaultChecked: true } };
export const Period: Story = {
  args: { name: 'period', value: 'weekend', label: 'Weekend', defaultChecked: true },
};
export const Disabled: Story = { args: { disabled: true, label: 'Jazz', value: 'Jazz' } };
export const LongLabel: Story = {
  args: { label: 'Experimental and improvised music', value: 'Experimental' },
};
