import type { Meta, StoryObj } from '@storybook/react-vite';

import * as icons from './icon';

const meta: Meta<typeof icons.NoteIcon> = {
  title: 'UI/Icon',
  component: icons.NoteIcon,
  tags: ['autodocs'],
};

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const AllIcons: Story = {
  render: () => (
    <ul className="grid max-w-xl grid-cols-2 gap-4 sm:grid-cols-4">
      {Object.entries(icons).map(([name, Icon]) => (
        <li key={name} className="flex items-center gap-2 text-xs">
          <Icon />
          {name}
        </li>
      ))}
    </ul>
  ),
};
