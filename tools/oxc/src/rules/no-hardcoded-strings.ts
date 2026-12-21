import { type Context, defineRule, type ESTree } from '@oxlint/plugins';

import { findVariable, initializer, memberName, propertyName, unwrap } from '../ast.ts';
import { isWebSource } from '../web-files.ts';

/** Props, attributes and fields whose text a person sees or hears. */
const SHOWN =
  /^(?:title|description|label|placeholder|alt|heading|message|caption|aria-(?:label|description|placeholder|roledescription|valuetext))$|(?:Title|Description|Label|Placeholder|Message|Text)$/;
/** Zod's option for the message of a failed check. */
const SHOWN_IN_OBJECT = new Set(['error']);
/** `<meta name="description">` and Open Graph's titles and descriptions. */
const SHOWN_META = /(?:^|:)(?:title|description)$/;
const NOTIFIERS = new Set(['toast', 'alert', 'confirm', 'prompt']);

const LETTER = /\p{L}/u;
/** Tells a sentence from an identifier such as `pending`, where a field could hold either. */
const PROSE = /^\P{L}*\p{Lu}|\p{L}\s|\s\p{L}/u;

/** Every text the app shows comes from libs/web-i18n. See docs/rules/web-i18n.md. */
export const noHardcodedStrings = defineRule({
  meta: {
    type: 'problem',
    docs: { description: 'Show only translated texts in the web app.' },
    messages: {
      text: 'A person sees this text, in one language only. Add it to libs/web-i18n/messages/<component>/en.json and vi.json, and show it with m.<key>() from @c3/web-i18n.',
    },
    schema: [],
  },
  create(context) {
    if (!isWebSource(context.filename)) {
      return {};
    }

    function check(value: ESTree.Node, isText = (text: string) => LETTER.test(text)): void {
      for (const node of textsIn(context, value)) {
        const content = node.type === 'Literal' ? node.value : quasisOf(node);
        if (isText(content)) {
          context.report({ node, messageId: 'text' });
        }
      }
    }

    return {
      JSXText(node) {
        if (LETTER.test(node.value)) {
          context.report({ node, messageId: 'text' });
        }
      },
      JSXExpressionContainer({ parent, expression }) {
        if (parent.type === 'JSXElement' || parent.type === 'JSXFragment') {
          check(expression);
        }
      },
      JSXAttribute({ name, value }) {
        if (value !== null && name.type === 'JSXIdentifier' && SHOWN.test(name.name)) {
          check(value.type === 'JSXExpressionContainer' ? value.expression : value);
        }
      },
      Property(node) {
        const name = propertyName(node.key);
        if (name === undefined || node.computed) {
          return;
        }
        if (SHOWN.test(name) || SHOWN_IN_OBJECT.has(name) || isShownMeta(node, name)) {
          // `{ label = 'Close' }` in a component's props.
          const value = node.value.type === 'AssignmentPattern' ? node.value.right : node.value;
          check(value, (text) => PROSE.test(text));
        }
      },
      CallExpression({ callee, arguments: [first] }) {
        if (first !== undefined && isNotifier(callee)) {
          check(first);
        }
      },
    };
  },
});

type Text = ESTree.StringLiteral | ESTree.TemplateLiteral;

function quasisOf({ quasis }: ESTree.TemplateLiteral): string {
  return quasis.map(({ value }) => value.raw).join('');
}

/** The strings an expression can turn into, as far as this file tells. */
function textsIn(
  context: Context,
  expression: ESTree.Node,
  seen: ReadonlySet<ESTree.Node> = new Set(),
): Text[] {
  const node = unwrap(expression);
  if (seen.has(node)) {
    return [];
  }
  const within = (...parts: readonly ESTree.Node[]) =>
    parts.flatMap((part) => textsIn(context, part, new Set([...seen, node])));

  if (node.type === 'Literal') {
    return typeof node.value === 'string' ? [node] : [];
  }
  if (node.type === 'TemplateLiteral') {
    return [node, ...within(...node.expressions)];
  }
  if (node.type === 'ConditionalExpression') {
    return within(node.consequent, node.alternate);
  }
  if (node.type === 'LogicalExpression') {
    return node.operator === '&&' ? within(node.right) : within(node.left, node.right);
  }
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    return within(node.left, node.right);
  }
  if (node.type === 'Identifier') {
    const value = initializer(findVariable(context, node, node.name));
    return value === undefined ? [] : within(value);
  }
  return node.type === 'MemberExpression' ? within(...fieldsOf(context, node)) : [];
}

/** `LABELS.done`, or every value of `LABELS` in `LABELS[status]`. */
function fieldsOf(context: Context, member: ESTree.MemberExpression): ESTree.Node[] {
  const { object } = member;
  if (object.type !== 'Identifier') {
    return [];
  }
  const value = initializer(findVariable(context, object, object.name));
  const table = value === undefined ? undefined : unwrap(value);
  if (table?.type !== 'ObjectExpression') {
    return [];
  }
  const wanted = memberName(member);
  return table.properties.flatMap((property) =>
    property.type === 'Property' && (member.computed || propertyName(property.key) === wanted)
      ? [property.value]
      : [],
  );
}

function isShownMeta({ parent }: ESTree.Node, name: string): boolean {
  if (name !== 'content' || parent?.type !== 'ObjectExpression') {
    return false;
  }
  return parent.properties.some(
    (property) =>
      property.type === 'Property' &&
      ['name', 'property'].includes(propertyName(property.key) ?? '') &&
      property.value.type === 'Literal' &&
      SHOWN_META.test(String(property.value.value)),
  );
}

/** `toast(...)`, `toast.error(...)`, `confirm(...)` or `window.confirm(...)`. */
function isNotifier(callee: ESTree.Expression): boolean {
  if (callee.type === 'Identifier') {
    return NOTIFIERS.has(callee.name);
  }
  if (callee.type !== 'MemberExpression' || callee.object.type !== 'Identifier') {
    return false;
  }
  return (
    callee.object.name === 'toast' ||
    (callee.object.name === 'window' && NOTIFIERS.has(memberName(callee) ?? ''))
  );
}
