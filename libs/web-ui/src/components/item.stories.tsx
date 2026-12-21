import type { Meta, StoryObj } from '@storybook/react-vite';

import { Button } from './button';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from './item';

const meta: Meta<typeof Item> = {
  title: 'UI/Item',
  component: Item,
  tags: ['autodocs'],
};

export default meta;
type Story = StoryObj<typeof meta>;

export const NoteListPreview: Story = {
  render: () => (
    <ItemGroup className="max-w-lg gap-3">
      <Item variant="outline" asChild>
        <li>
          <ItemContent>
            <ItemTitle>Groceries</ItemTitle>
            <ItemDescription>Milk, eggs, sourdough bread, and coffee beans.</ItemDescription>
          </ItemContent>
          <ItemActions>
            <Button type="button" size="sm" variant="ghost">
              Open
            </Button>
          </ItemActions>
        </li>
      </Item>
      <Item variant="muted" asChild>
        <li>
          <ItemContent>
            <ItemTitle>Weekend plans</ItemTitle>
            <ItemDescription>Book train tickets and check the weather forecast.</ItemDescription>
          </ItemContent>
        </li>
      </Item>
    </ItemGroup>
  ),
};
