import { defineRule } from '@oxlint/plugins';

const ROUTE_FILE = /\/apps\/web\/src\/routes\/(?!.*\.spec\.tsx?$)/;
/** The contract's root export is the SDK, which skips the query cache. */
const ALLOWED = /^(?:\.|@tanstack\/react-router$|zod$|@c3\/(?!api-contract$))/;

/** Keeps route files to wiring. See docs/rules/web-architecture.md. */
export const routeFilesCompose = defineRule({
  meta: {
    type: 'problem',
    docs: { description: 'Limit what a route file of the web app may import.' },
    messages: {
      compose:
        'A route only composes: it loads generated query options and renders a feature. Move hooks, state and requests to a libs/web-feature-* library.',
    },
    schema: [],
  },
  create(context) {
    if (!ROUTE_FILE.test(context.filename.replaceAll('\\', '/'))) {
      return {};
    }
    return {
      ImportDeclaration(node) {
        const isTypeOnly =
          node.importKind === 'type' ||
          (node.specifiers.length > 0 &&
            node.specifiers.every(
              (specifier) =>
                specifier.type === 'ImportSpecifier' && specifier.importKind === 'type',
            ));
        if (!isTypeOnly && !ALLOWED.test(node.source.value)) {
          context.report({ node: node.source, messageId: 'compose' });
        }
      },
    };
  },
});
