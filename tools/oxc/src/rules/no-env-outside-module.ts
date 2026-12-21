import { defineRule, type ESTree } from '@oxlint/plugins';

/** Files that ship with an app or a library; scripts and tool configs live outside `src/`. */
const SOURCE = /\/(?:apps|libs)\/[^/]+\/src\//;
const ENV_MODULE = /\/src\/env\/|\/apps\/api\/src\/config\/config\.ts$/;
const SPEC = /\.spec\.tsx?$/;
const HOLDERS = new Set(['process', 'Bun']);
const PROCESS_MODULES = new Set(['process', 'node:process']);

/** Environment variables are read and checked in one place per app. See docs/rules/web-env.md. */
export const noEnvOutsideModule = defineRule({
  meta: {
    type: 'problem',
    docs: { description: 'Read environment variables only in the module that validates them.' },
    messages: {
      elsewhere:
        'Read the environment only in src/env/ (apps/api: src/config/config.ts), where a schema checks it. Add the variable there and import the parsed value.',
    },
    schema: [],
  },
  create(context) {
    const file = context.filename.replaceAll('\\', '/');
    if (!SOURCE.test(file) || ENV_MODULE.test(file) || SPEC.test(file)) {
      return {};
    }
    return {
      MemberExpression(node) {
        if (
          propertyName(node) !== 'env' ||
          !(isEnvHolder(node.object) || node.object.type === 'MetaProperty')
        ) {
          return;
        }
        const { parent } = node;
        const isBuildFlag =
          node.object.type === 'MetaProperty' &&
          parent.type === 'MemberExpression' &&
          propertyName(parent) === 'SSR';
        if (!isBuildFlag) {
          context.report({ node, messageId: 'elsewhere' });
        }
      },
      VariableDeclarator({ id, init }) {
        if (id.type !== 'ObjectPattern' || init === null || !isEnvHolder(init)) {
          return;
        }
        for (const property of id.properties) {
          if (
            property.type === 'Property' &&
            property.key.type === 'Identifier' &&
            property.key.name === 'env'
          ) {
            context.report({ node: property, messageId: 'elsewhere' });
          }
        }
      },
      ImportDeclaration({ source, specifiers }) {
        if (!PROCESS_MODULES.has(source.value)) {
          return;
        }
        for (const specifier of specifiers) {
          if (
            specifier.type === 'ImportSpecifier' &&
            specifier.imported.type === 'Identifier' &&
            specifier.imported.name === 'env'
          ) {
            context.report({ node: specifier, messageId: 'elsewhere' });
          }
        }
      },
    };
  },
});

/** `process`, `Bun`, or either one read from `globalThis`. */
function isEnvHolder(node: ESTree.Node): boolean {
  if (node.type === 'Identifier') {
    return HOLDERS.has(node.name);
  }
  return (
    node.type === 'MemberExpression' &&
    node.object.type === 'Identifier' &&
    node.object.name === 'globalThis' &&
    HOLDERS.has(propertyName(node) ?? '')
  );
}

function propertyName({ computed, property }: ESTree.MemberExpression): string | undefined {
  if (!computed && property.type === 'Identifier') {
    return property.name;
  }
  return property.type === 'Literal' && typeof property.value === 'string'
    ? property.value
    : undefined;
}
