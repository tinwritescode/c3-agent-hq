import { defineRule, type ESTree } from '@oxlint/plugins';

import { findVariable, memberName } from '../ast.ts';

const PACKAGE = '@c3/web-i18n';
const READS_LOCALE = new Set(['getLocale', 'localizeHref']);
/** They call the function they are given at once, so it runs where they are called. */
const ITERATORS = new Set(['map', 'flatMap', 'filter', 'forEach', 'reduce', 'toSorted', 'from']);

/** Texts are read once per page, never once per server. See docs/rules/web-i18n.md. */
export const localeAtRender = defineRule({
  meta: {
    type: 'problem',
    docs: { description: 'Read the locale and the texts while a page renders.' },
    messages: {
      module:
        'This runs once, when the module loads, so the server answers everybody in English. Call it inside a component, a loader or `head`; a table can hold the function itself: { save: m.note_editor_save }.',
      dynamic:
        'This puts every text of the app in the browser bundle. Name the text: m.<key>(). To choose one by value, use a `switch` or a table of functions.',
    },
    schema: [],
  },
  create(context) {
    return {
      ImportDeclaration(node) {
        if (node.source.value !== PACKAGE) {
          return;
        }
        for (const { local, ...specifier } of node.specifiers) {
          const imported =
            specifier.type === 'ImportSpecifier' && specifier.imported.type === 'Identifier'
              ? specifier.imported.name
              : undefined;
          for (const { identifier } of findVariable(context, node, local.name)?.references ?? []) {
            const { parent } = identifier;
            if (imported === 'm') {
              if (parent?.type !== 'MemberExpression' || parent.computed) {
                context.report({ node: identifier, messageId: 'dynamic' });
              } else if (isCallee(parent) && runsWithModule(parent)) {
                context.report({ node: parent, messageId: 'module' });
              }
            } else if (
              READS_LOCALE.has(imported ?? '') &&
              isCallee(identifier) &&
              runsWithModule(identifier)
            ) {
              context.report({ node: identifier, messageId: 'module' });
            }
          }
        }
      },
    };
  },
});

function isCallee(node: ESTree.Node): boolean {
  return node.parent?.type === 'CallExpression' && node.parent.callee === node;
}

function runsWithModule(node: ESTree.Node): boolean {
  for (let current = node.parent; current; current = current.parent) {
    const isFunction =
      current.type === 'FunctionDeclaration' ||
      current.type === 'FunctionExpression' ||
      current.type === 'ArrowFunctionExpression';
    if (isFunction && !isIteratorCallback(current)) {
      return false;
    }
  }
  return true;
}

function isIteratorCallback(node: ESTree.Node): boolean {
  const { parent } = node;
  return (
    parent?.type === 'CallExpression' &&
    parent.callee !== node &&
    ITERATORS.has(memberName(parent.callee) ?? '')
  );
}
