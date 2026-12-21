import type { Meta, StoryObj } from '@storybook/react-vite';

import { Button } from './button';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from './card';

const meta: Meta<typeof Card> = {
  title: 'UI/Card',
  component: Card,
  tags: ['autodocs'],
};

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => (
    <Card className="max-w-md">
      <CardHeader>
        <CardTitle>Groceries</CardTitle>
        <CardDescription>Updated 2 minutes ago</CardDescription>
        <CardAction>
          <Button type="button" size="sm" variant="outline">
            Edit
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        <p className="text-sm">Milk, eggs, sourdough bread, and coffee beans.</p>
      </CardContent>
      <CardFooter>
        <Button type="button" size="sm">
          Open Note
        </Button>
      </CardFooter>
    </Card>
  ),
};
