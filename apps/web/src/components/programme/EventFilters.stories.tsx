import type { Meta, StoryObj } from '@storybook/react-vite';
import { EventFilters } from './EventFilters';
import { ComponentPreview, InteractivePreview } from './StoryPreview';
import { ResultsSummary, EmptyState } from './ResultsSummary';

const meta = {
  title: 'Components/Event filters',
  component: EventFilters,
  args: { enhanced: true },
  decorators: [
    (Story) => (
      <InteractivePreview>
        <ComponentPreview>
          <Story />
          <ResultsSummary count={0} />
          <EmptyState />
        </ComponentPreview>
      </InteractivePreview>
    ),
  ],
  parameters: {
    docs: {
      description: {
        component:
          'Native period/genre radios and date disclosure. This isolated story has no event list; use Pages/Programme for result filtering.',
      },
    },
  },
} satisfies Meta<typeof EventFilters>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Default: Story = {};
export const Mobile: Story = { globals: { viewport: { value: 'iphone12', isRotated: false } } };
