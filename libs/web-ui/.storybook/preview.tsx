import { WCAG_22_AA_TAGS } from '@c3/web-util/a11y';
import type { Preview } from '@storybook/react-vite';

import './storybook.css';

const preview: Preview = {
  globalTypes: {
    theme: {
      name: 'Theme',
      description: 'Color theme applied to the document root',
      toolbar: {
        icon: 'mirror',
        items: [
          { value: 'light', title: 'Light' },
          { value: 'dark', title: 'Dark' },
        ],
        dynamicTitle: true,
      },
    },
  },
  initialGlobals: {
    theme: 'light',
  },
  decorators: [
    (Story, context) => {
      const theme = context.globals['theme'] === 'dark' ? 'dark' : 'light';
      if (typeof document !== 'undefined') {
        document.documentElement.classList.toggle('dark', theme === 'dark');
      }
      return (
        <div className="bg-background text-foreground min-h-24 p-6">
          <Story />
        </div>
      );
    },
  ],
  parameters: {
    backgrounds: { disable: true },
    controls: {
      matchers: {
        color: /(background|color)$/i,
        date: /Date$/i,
      },
    },
    a11y: {
      // Fail Vitest story tests on any WCAG 2.2 AA violation.
      test: 'error',
      options: {
        runOnly: {
          type: 'tag',
          values: [...WCAG_22_AA_TAGS],
        },
      },
    },
  },
};

export default preview;
