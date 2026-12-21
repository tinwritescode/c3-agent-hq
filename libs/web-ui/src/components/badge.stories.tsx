import type { Meta, StoryObj } from '@storybook/react-vite';

import { Badge } from './badge';

const meta: Meta<typeof Badge> = {
  title: 'UI/Badge',
  component: Badge,
  tags: ['autodocs'],
  args: {
    children: 'Unsynced',
  },
};

export default meta;
type Story = StoryObj<typeof meta>;

export const Variants: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-2">
      <Badge variant="default">Default</Badge>
      <Badge variant="secondary">Secondary</Badge>
      <Badge variant="outline">Outline</Badge>
      <Badge variant="warning">Pending</Badge>
      <Badge variant="success">Completed</Badge>
      <Badge variant="destructive">Failed</Badge>
    </div>
  ),
};

export const WithDot: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-2">
      <Badge variant="warning" dot>
        Unsynced Note
      </Badge>
      <Badge variant="success" dot>
        Completed
      </Badge>
      <Badge variant="destructive" dot>
        Failed
      </Badge>
    </div>
  ),
};
