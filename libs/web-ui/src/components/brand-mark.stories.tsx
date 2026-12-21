import type { Meta, StoryObj } from '@storybook/react-vite';

import { BrandMark } from './brand-mark';

const meta: Meta<typeof BrandMark> = {
  title: 'UI/BrandMark',
  component: BrandMark,
  tags: ['autodocs'],
};

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const WithName: Story = {
  render: () => (
    <span className="flex items-center gap-2.5 text-sm font-semibold">
      <BrandMark />
      C3 Notes
    </span>
  ),
};

export const Large: Story = { args: { className: 'size-12' } };
