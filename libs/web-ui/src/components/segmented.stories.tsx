import type { Meta, StoryObj } from '@storybook/react-vite';

import { SegmentedItem, segmentedTrack } from './segmented';

const meta: Meta<typeof SegmentedItem> = {
  title: 'UI/Segmented',
  component: SegmentedItem,
  tags: ['autodocs'],
};

export default meta;
type Story = StoryObj<typeof meta>;

export const Buttons: Story = {
  render: () => (
    <fieldset className={segmentedTrack}>
      <legend className="sr-only">Density</legend>
      <SegmentedItem type="button" aria-pressed="true">
        Comfortable
      </SegmentedItem>
      <SegmentedItem type="button" aria-pressed="false">
        Compact
      </SegmentedItem>
    </fieldset>
  ),
};

export const Links: Story = {
  render: () => (
    <nav aria-label="Language" className={segmentedTrack}>
      <SegmentedItem asChild>
        <a href="#en" aria-current="true">
          English
        </a>
      </SegmentedItem>
      <SegmentedItem asChild>
        <a href="#vi" lang="vi">
          Tiếng Việt
        </a>
      </SegmentedItem>
    </nav>
  ),
};
