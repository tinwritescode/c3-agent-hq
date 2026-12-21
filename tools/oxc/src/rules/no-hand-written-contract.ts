import { readFileSync } from 'node:fs';

import { type Context, defineRule, type ESTree, type Variable } from '@oxlint/plugins';
import { z } from 'zod';

import { findVariable, initializer, memberName, propertyName, unwrap } from '../ast.ts';

const CONTRACT_PACKAGE = '@c3/api-contract';
const CONTRACT_DOCUMENT = new URL(
  '../../../../libs/api-contract/src/generated/openapi.json',
  import.meta.url,
);

const QUERY_KEY_METHODS: ReadonlySet<string> = new Set([
  'getQueryData',
  'setQueryData',
  'getQueryState',
  'getQueryDefaults',
  'setQueryDefaults',
]);
const ZOD_OBJECT_METHODS: ReadonlySet<string> = new Set(['object', 'strictObject', 'looseObject']);
const GLOBAL_OBJECTS: ReadonlySet<string> = new Set(['window', 'globalThis', 'self']);
const API_PATH = /\/api\/v\d+(?:\/|$)/;

const documentSchema = z.object({
  components: z.object({
    schemas: z.record(
      z.string(),
      z.object({ properties: z.record(z.string(), z.unknown()).default({}) }),
    ),
  }),
});

interface Contract {
  /** Schema name by its sorted property names; only schemas with two or more properties. */
  readonly schemaByShape: ReadonlyMap<string, string>;
  readonly schemaNames: ReadonlySet<string>;
  /** Property names only the API spells with an underscore, such as `created_at`. */
  readonly wireFields: ReadonlySet<string>;
}

function shapeOf(fields: readonly string[]): string {
  return fields.toSorted().join(',');
}

function loadContract(): Contract {
  const document = documentSchema.parse(JSON.parse(readFileSync(CONTRACT_DOCUMENT, 'utf8')));
  const schemaByShape = new Map<string, string>();
  const wireFields = new Set<string>();
  for (const [name, schema] of Object.entries(document.components.schemas)) {
    const fields = Object.keys(schema.properties);
    const shape = shapeOf(fields);
    if (fields.length > 1 && !schemaByShape.has(shape)) {
      schemaByShape.set(shape, name);
    }
    for (const field of fields) {
      if (field.includes('_')) {
        wireFields.add(field);
      }
    }
  }
  return {
    schemaByShape,
    schemaNames: new Set(Object.keys(document.components.schemas)),
    wireFields,
  };
}

const contract = loadContract();

function isContractVariable(context: Context, variable: Variable | undefined): boolean {
  const definition = variable?.defs[0];
  if (definition?.type === 'ImportBinding') {
    const { parent } = definition;
    return parent?.type === 'ImportDeclaration' && parent.source.value.startsWith(CONTRACT_PACKAGE);
  }
  if (definition?.type === 'FunctionName') {
    return false;
  }
  const value = initializer(variable);
  return value === undefined || isContractKey(context, value);
}

/** Whether a query key comes from the contract, or from a place this file cannot see into. */
function isContractKey(context: Context, expression: ESTree.Node): boolean {
  const node = unwrap(expression);
  if (node.type === 'Identifier') {
    return isContractVariable(context, findVariable(context, node, node.name));
  }
  if (node.type === 'MemberExpression') {
    // `options.queryKey`: the key was checked where the options were built.
    return memberName(node) === 'queryKey' || isContractKey(context, node.object);
  }
  if (node.type === 'CallExpression') {
    return isContractKey(context, node.callee);
  }
  if (node.type === 'ConditionalExpression') {
    return isContractKey(context, node.consequent) && isContractKey(context, node.alternate);
  }
  return false;
}

function holdsApiPath(context: Context, expression: ESTree.Node): boolean {
  const node = unwrap(expression);
  if (node.type === 'Literal') {
    return typeof node.value === 'string' && API_PATH.test(node.value);
  }
  if (node.type === 'TemplateLiteral') {
    return node.quasis.some((quasi) => API_PATH.test(quasi.value.raw));
  }
  if (node.type === 'BinaryExpression') {
    return holdsApiPath(context, node.left) || holdsApiPath(context, node.right);
  }
  if (node.type === 'NewExpression') {
    return node.arguments.some((argument) => holdsApiPath(context, argument));
  }
  if (node.type === 'Identifier') {
    const value = initializer(findVariable(context, node, node.name));
    return value !== undefined && holdsApiPath(context, value);
  }
  return false;
}

function isFetch(callee: ESTree.Expression): boolean {
  if (callee.type === 'MemberExpression') {
    return (
      memberName(callee) === 'fetch' &&
      callee.object.type === 'Identifier' &&
      GLOBAL_OBJECTS.has(callee.object.name)
    );
  }
  return callee.type === 'Identifier' && callee.name === 'fetch';
}

/**
 * ADR 0003: the API owns the contract. Request and response types, API schemas and query keys come
 * from the generated `@c3/api-contract`; a hand-written copy drifts from the API without an error.
 */
export const noHandWrittenContract = defineRule({
  meta: {
    type: 'problem',
    docs: { description: 'Forbid hand-written API types, schemas, requests and query keys.' },
    messages: {
      queryKey:
        'Take the query key from @c3/api-contract/react-query (such as listNotesQueryKey()); a hand-written key misses the cached queries.',
      schemaName: '{{name}} is an API schema. Import it from @c3/api-contract.',
      wireField:
        '`{{field}}` is an API field. Derive this shape from the generated type or Zod schema in @c3/api-contract.',
      schemaCopy:
        'This repeats the API schema {{schema}}. Import or derive it from @c3/api-contract.',
      request: 'Call the API through the generated SDK in @c3/api-contract, not a raw request.',
    },
    schema: [],
  },
  create(context) {
    function checkName(id: ESTree.BindingIdentifier): void {
      if (contract.schemaNames.has(id.name)) {
        context.report({ node: id, messageId: 'schemaName', data: { name: id.name } });
      }
    }

    function checkShape(node: ESTree.Node, names: readonly (string | undefined)[]): void {
      const fields = names.filter((name) => name !== undefined);
      const field = fields.find((name) => contract.wireFields.has(name));
      if (field !== undefined) {
        context.report({ node, messageId: 'wireField', data: { field } });
        return;
      }
      const schema = contract.schemaByShape.get(shapeOf(fields));
      if (schema !== undefined && fields.length === names.length) {
        context.report({ node, messageId: 'schemaCopy', data: { schema } });
      }
    }

    function checkMembers(node: ESTree.Node, members: readonly ESTree.TSSignature[]): void {
      checkShape(
        node,
        members.map((member) =>
          member.type === 'TSPropertySignature' ? propertyName(member.key) : undefined,
        ),
      );
    }

    function checkQueryKey(node: ESTree.Node): void {
      if (!isContractKey(context, node)) {
        context.report({ node, messageId: 'queryKey' });
      }
    }

    function checkRequest(node: ESTree.Node, target: ESTree.Node | undefined): void {
      if (target && holdsApiPath(context, target)) {
        context.report({ node, messageId: 'request' });
      }
    }

    return {
      TSInterfaceDeclaration(node) {
        checkName(node.id);
      },
      TSTypeAliasDeclaration(node) {
        checkName(node.id);
      },
      TSInterfaceBody(node) {
        checkMembers(node, node.body);
      },
      TSTypeLiteral(node) {
        checkMembers(node, node.members);
      },
      ObjectExpression(node) {
        for (const property of node.properties) {
          if (property.type === 'Property' && propertyName(property.key) === 'queryKey') {
            checkQueryKey(property.value);
          }
        }
      },
      CallExpression(node) {
        const [first] = node.arguments;
        if (isFetch(node.callee)) {
          checkRequest(node, first);
        }
        const method = memberName(node.callee);
        if (first && method !== undefined && QUERY_KEY_METHODS.has(method)) {
          checkQueryKey(first);
        }
        if (
          first?.type === 'ObjectExpression' &&
          method !== undefined &&
          ZOD_OBJECT_METHODS.has(method)
        ) {
          checkShape(
            first,
            first.properties.map((property) =>
              property.type === 'Property' ? propertyName(property.key) : undefined,
            ),
          );
        }
      },
      NewExpression(node) {
        if (node.callee.type === 'Identifier' && node.callee.name === 'Request') {
          checkRequest(node, node.arguments[0]);
        }
      },
    };
  },
});
