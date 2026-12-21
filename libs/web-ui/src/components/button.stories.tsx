import type { Meta, StoryObj } from '@storybook/react-vite';

import { Button } from './button';
import { TrashIcon } from './icon';

const meta: Meta<typeof Button> = {
  title: 'UI/Button',
  component: Button,
  tags: ['autodocs'],
  args: {
    type: 'button',
    children: 'Save Note',
  },
};

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Variants: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-3">
      <Button type="button" variant="default">
        Primary
      </Button>
      <Button type="button" variant="secondary">
        Secondary
      </Button>
      <Button type="button" variant="outline">
        Outline
      </Button>
      <Button type="button" variant="ghost">
        Ghost
      </Button>
      <Button type="button" variant="destructive">
        Delete Note
      </Button>
      <Button type="button" variant="destructive-quiet">
        <TrashIcon />
        Delete
      </Button>
      <Button type="button" variant="link">
        View all Notes
      </Button>
    </div>
  ),
};

export const Sizes: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-3">
      <Button type="button" size="xs">
        Extra small
      </Button>
      <Button type="button" size="sm">
        Small
      </Button>
      <Button type="button" size="default">
        Default
      </Button>
      <Button type="button" size="lg">
        Large
      </Button>
    </div>
  ),
};

export const Disabled: Story = {
  args: {
    disabled: true,
    children: 'Saving…',
  },
};
