import type { Meta, StoryObj } from '@storybook/react-vite';

import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from './alert-dialog';
import { Button } from './button';

const meta: Meta<typeof AlertDialog> = {
  title: 'UI/AlertDialog',
  component: AlertDialog,
  tags: ['autodocs'],
};

export default meta;
type Story = StoryObj<typeof meta>;

export const Open: Story = {
  args: {
    open: true,
    onOpenChange: () => {},
    children: null,
  },
  render: (args) => (
    <AlertDialog open={args.open} onOpenChange={args.onOpenChange}>
      <AlertDialogHeader>
        <AlertDialogTitle>Delete this Note?</AlertDialogTitle>
        <AlertDialogDescription>
          Deleting this Note removes it permanently and cannot be undone.
        </AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <Button type="button" variant="outline">
          Cancel
        </Button>
        <Button type="button" variant="destructive">
          Delete Note
        </Button>
      </AlertDialogFooter>
    </AlertDialog>
  ),
};
