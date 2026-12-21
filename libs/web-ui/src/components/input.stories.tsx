import type { Meta, StoryObj } from '@storybook/react-vite';

import { Input } from './input';
import { Label } from './label';

const meta: Meta<typeof Input> = {
  title: 'UI/Input',
  component: Input,
  tags: ['autodocs'],
};

export default meta;
type Story = StoryObj<typeof meta>;

export const WithLabel: Story = {
  render: () => (
    <div className="flex max-w-sm flex-col gap-2">
      <Label htmlFor="story-note-title">Note title</Label>
      <Input id="story-note-title" type="text" placeholder="Groceries" />
    </div>
  ),
};

export const Invalid: Story = {
  render: () => (
    <div className="flex max-w-sm flex-col gap-2">
      <Label htmlFor="story-note-title-invalid">Note title</Label>
      <Input
        id="story-note-title-invalid"
        type="text"
        aria-invalid="true"
        aria-describedby="story-note-title-error"
        defaultValue=""
      />
      <p id="story-note-title-error" className="text-danger-foreground text-sm">
        Title is required.
      </p>
    </div>
  ),
};
