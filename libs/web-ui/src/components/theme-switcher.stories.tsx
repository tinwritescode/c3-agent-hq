import type { Meta, StoryObj } from '@storybook/react-vite';

import { ThemeSwitcher } from './theme-switcher';

const meta: Meta<typeof ThemeSwitcher> = {
  title: 'UI/ThemeSwitcher',
  component: ThemeSwitcher,
  tags: ['autodocs'],
};

export default meta;
type Story = StoryObj<typeof meta>;

export const System: Story = {
  args: {
    preference: 'system',
    onPreferenceChange: () => {},
  },
};

export const Light: Story = {
  args: {
    preference: 'light',
    onPreferenceChange: () => {},
  },
};

export const Dark: Story = {
  args: {
    preference: 'dark',
    onPreferenceChange: () => {},
  },
};
