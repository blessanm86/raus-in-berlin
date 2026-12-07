import type { Meta, StoryObj } from '@storybook/react-vite';
import { ProgrammeHeader, ProgrammeFooter } from './ProgrammeHeader';
import { ComponentPreview } from './StoryPreview';

const meta = {
  title: 'Components/Layout',
  component: ProgrammeHeader,
  decorators: [
    (Story) => (
      <ComponentPreview>
        <Story />
      </ComponentPreview>
    ),
  ],
} satisfies Meta<typeof ProgrammeHeader>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Header: Story = {};
export const Footer: Story = { render: () => <ProgrammeFooter /> };
export const MobileHeader: Story = {
  globals: { viewport: { value: 'iphone12', isRotated: false } },
};
