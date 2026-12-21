import type { Meta, StoryObj } from '@storybook/react-vite';

import { Label } from './label';
import { Select } from './select';

const meta: Meta<typeof Select> = {
  title: 'UI/Select',
  component: Select,
  tags: ['autodocs'],
};

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => (
    <div className="flex max-w-xs flex-col gap-2">
      <Label htmlFor="sort">Sort Notes</Label>
      <Select id="sort" defaultValue="newest">
        <option value="newest">Newest first</option>
        <option value="oldest">Oldest first</option>
      </Select>
    </div>
  ),
};

export const Disabled: Story = {
  render: () => (
    <Select aria-label="Sort Notes" disabled>
      <option>Newest first</option>
    </Select>
  ),
};
