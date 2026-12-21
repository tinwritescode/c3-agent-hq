import type { Meta, StoryObj } from '@storybook/react-vite';

import { FilePicker } from './file-picker';

const meta: Meta<typeof FilePicker> = {
  title: 'UI/FilePicker',
  component: FilePicker,
  tags: ['autodocs'],
  args: { label: 'Attach files' },
};

export default meta;
type Story = StoryObj<typeof meta>;

export const Button: Story = {};

export const Dropzone: Story = {
  args: {
    variant: 'dropzone',
    hint: 'PNG, JPEG, WebP, GIF, PDF or TXT, up to 10 MB each, max 10 per Note.',
    className: 'max-w-sm',
  },
};

export const Disabled: Story = {
  args: { ...Dropzone.args, disabled: true },
};
