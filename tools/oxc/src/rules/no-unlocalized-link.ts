import { defineRule, type ESTree } from '@oxlint/plugins';

import { isWebSource } from '../web-files.ts';

/** A path of this app; `//host` is another site. */
const OWN_PATH = /^\/(?!\/)/;

/** A link inside the app keeps the reader's language. See docs/rules/web-i18n.md. */
export const noUnlocalizedLink = defineRule({
  meta: {
    type: 'problem',
    docs: { description: 'Link inside the web app with the router, which keeps the locale.' },
    messages: {
      link: 'This address ignores the language of the page. Use <Link to="..."> from @tanstack/react-router, which adds the locale.',
    },
    schema: [],
  },
  create(context) {
    if (!isWebSource(context.filename)) {
      return {};
    }
    return {
      JSXAttribute({ name, value, parent }) {
        const isAnchorHref =
          name.name === 'href' &&
          parent.type === 'JSXOpeningElement' &&
          parent.name.type === 'JSXIdentifier' &&
          parent.name.name === 'a';
        if (isAnchorHref && value !== null && OWN_PATH.test(startOf(value))) {
          context.report({ node: value, messageId: 'link' });
        }
      },
    };
  },
});

function startOf(value: ESTree.Node): string {
  const node = value.type === 'JSXExpressionContainer' ? value.expression : value;
  if (node.type === 'TemplateLiteral') {
    return node.quasis[0]?.value.raw ?? '';
  }
  return node.type === 'Literal' && typeof node.value === 'string' ? node.value : '';
}
