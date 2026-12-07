import type { Meta, StoryObj } from '@storybook/react-vite';
import { EmptyState, ResultsSummary } from './ResultsSummary';
import { ComponentPreview } from './StoryPreview';

const meta = {
  title: 'Components/Results and empty state',
  component: ResultsSummary,
  args: { count: 150 },
  decorators: [
    (Story) => (
      <ComponentPreview>
        <Story />
      </ComponentPreview>
    ),
  ],
} satisfies Meta<typeof ResultsSummary>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Results: Story = {};
export const SingleResult: Story = { args: { count: 1 } };
export const Empty: Story = {
  render: () => (
    <>
      <ResultsSummary count={0} />
      <EmptyState visible />
    </>
  ),
  parameters: {
    docs: {
      description: { story: 'Visual specimen; recovery is interactive in Pages/Programme.' },
    },
  },
};
