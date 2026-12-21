import type { Meta, StoryObj } from '@storybook/react-vite';

import { Banner } from './banner';
import { ClockIcon, CloudOffIcon } from './icon';

const meta: Meta<typeof Banner> = {
  title: 'UI/Banner',
  component: Banner,
  tags: ['autodocs'],
};

export default meta;
type Story = StoryObj<typeof meta>;

export const Offline: Story = {
  render: () => (
    <Banner>
      <CloudOffIcon />
      Offline — showing saved Notes.
    </Banner>
  ),
};

export const RateLimited: Story = {
  render: () => (
    <Banner aria-atomic="true">
      <ClockIcon />
      Too many requests. Trying again in 12s…
    </Banner>
  ),
};
