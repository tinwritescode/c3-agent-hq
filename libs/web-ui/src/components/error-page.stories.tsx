import type { Meta, StoryObj } from '@storybook/react-vite';

import { Button } from './button';
import { ErrorPage } from './error-page';

const meta: Meta<typeof ErrorPage> = {
  title: 'UI/ErrorPage',
  component: ErrorPage,
  tags: ['autodocs'],
  args: {
    title: 'Something went wrong on our side',
    description: 'Try again in a moment, or share the request id with support.',
    requestId: 'req_01J9Z2K4M8N0P3Q5R7S9T1V3W5',
  },
};

export default meta;
type Story = StoryObj<typeof meta>;

export const WithAction: Story = {
  render: (args) => (
    <ErrorPage {...args}>
      <Button type="button">Try again</Button>
    </ErrorPage>
  ),
};

export const WithoutRequestId: Story = {
  args: {
    title: 'Page not found',
    description: 'The Note or page you asked for does not exist.',
    requestId: undefined,
  },
};
