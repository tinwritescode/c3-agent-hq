import type { Context, ESTree, Variable } from '@oxlint/plugins';

export function propertyName(node: ESTree.PropertyKey): string | undefined {
  if (node.type === 'Identifier') {
    return node.name;
  }
  return node.type === 'Literal' && typeof node.value === 'string' ? node.value : undefined;
}

export function memberName(node: ESTree.Expression): string | undefined {
  return node.type === 'MemberExpression' && !node.computed
    ? propertyName(node.property)
    : undefined;
}

export function unwrap(node: ESTree.Node): ESTree.Node {
  return node.type === 'TSAsExpression' ||
    node.type === 'TSSatisfiesExpression' ||
    node.type === 'TSNonNullExpression' ||
    node.type === 'ParenthesizedExpression' ||
    node.type === 'ChainExpression'
    ? unwrap(node.expression)
    : node;
}

export function findVariable(
  context: Context,
  node: ESTree.Node,
  name: string,
): Variable | undefined {
  let scope = context.sourceCode.getScope(node);
  for (;;) {
    const variable = scope.set.get(name);
    if (variable) {
      return variable;
    }
    if (!scope.upper) {
      return undefined;
    }
    scope = scope.upper;
  }
}

/** The value a plain `const name = value` gives an identifier. */
export function initializer(variable: Variable | undefined): ESTree.Expression | undefined {
  const node = variable?.defs[0]?.node;
  return node?.type === 'VariableDeclarator' && node.id.type === 'Identifier'
    ? (node.init ?? undefined)
    : undefined;
}
