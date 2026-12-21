import type { Meta, StoryObj } from '@storybook/react-vite';

import { Progress } from './progress';

const meta: Meta<typeof Progress> = {
  title: 'UI/Progress',
  component: Progress,
  tags: ['autodocs'],
  args: { 'aria-label': 'Upload progress', className: 'max-w-sm' },
};

export default meta;
type Story = StoryObj<typeof meta>;

export const Halfway: Story = { args: { value: 52, max: 100 } };

export const Complete: Story = { args: { value: 100, max: 100 } };

export const UnknownTotal: Story = {};
