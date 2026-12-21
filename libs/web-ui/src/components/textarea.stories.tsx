import type { Meta, StoryObj } from '@storybook/react-vite';

import { Label } from './label';
import { Textarea } from './textarea';

const meta: Meta<typeof Textarea> = {
  title: 'UI/Textarea',
  component: Textarea,
  tags: ['autodocs'],
};

export default meta;
type Story = StoryObj<typeof meta>;

export const WithLabel: Story = {
  render: () => (
    <div className="flex max-w-md flex-col gap-2">
      <Label htmlFor="story-note-body">Note body</Label>
      <Textarea
        id="story-note-body"
        rows={4}
        placeholder="Write your Note here…"
        defaultValue="Remember to review the pull request before Friday."
      />
    </div>
  ),
};
