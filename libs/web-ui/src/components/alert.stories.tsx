import type { Meta, StoryObj } from '@storybook/react-vite';

import { Alert, AlertDescription, AlertTitle } from './alert';

const meta: Meta<typeof Alert> = {
  title: 'UI/Alert',
  component: Alert,
  tags: ['autodocs'],
};

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => (
    <Alert>
      <AlertTitle>Draft saved on this device</AlertTitle>
      <AlertDescription>
        Your unsaved changes will be kept if you leave and come back.
      </AlertDescription>
    </Alert>
  ),
};

export const Destructive: Story = {
  render: () => (
    <Alert variant="destructive">
      <AlertTitle>Could not save Note</AlertTitle>
      <AlertDescription>The server rejected the request. Try again in a moment.</AlertDescription>
    </Alert>
  ),
};
