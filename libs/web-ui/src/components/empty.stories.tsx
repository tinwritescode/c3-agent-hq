import type { Meta, StoryObj } from '@storybook/react-vite';

import { Button } from './button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from './empty';

const meta: Meta<typeof Empty> = {
  title: 'UI/Empty',
  component: Empty,
  tags: ['autodocs'],
};

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => (
    <Empty className="border">
      <EmptyHeader>
        <EmptyTitle>No Notes yet</EmptyTitle>
        <EmptyDescription>
          Create your first Note or import existing ones from CSV.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button type="button">New Note</Button>
      </EmptyContent>
    </Empty>
  ),
};
