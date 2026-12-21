import ts from 'typescript';

const TEST_FUNCTIONS: ReadonlySet<string> = new Set(['test', 'it']);
const GROUP_FUNCTIONS: ReadonlySet<string> = new Set(['describe', 'suite']);
const SKIPPING_MODIFIERS: ReadonlySet<string> = new Set(['skip', 'todo', 'fixme']);

/** Names of the tests a test file runs, as written in the source (`%s` placeholders included). */
export function listRunningTests(path: string, source: string): ReadonlySet<string> {
  if (path.endsWith('.go')) {
    const names = source.matchAll(/^func (Test\w+)\(\w+ \*testing\.T\)/gm);
    return new Set(Array.from(names, (match) => match[1] ?? ''));
  }

  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = readCallee(node.expression);
      const isTest = TEST_FUNCTIONS.has(callee.name);
      const isGroup =
        GROUP_FUNCTIONS.has(callee.name) || callee.modifiers.some((m) => GROUP_FUNCTIONS.has(m));
      if ((isTest || isGroup) && callee.modifiers.some((m) => SKIPPING_MODIFIERS.has(m))) {
        return;
      }
      const [title] = node.arguments;
      if (isTest && !isGroup && title && ts.isStringLiteralLike(title)) {
        names.add(title.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(path, source, ts.ScriptTarget.Latest));
  return names;
}

/** `test.describe.skip(...)`, `test.each(rows)(...)`: the function and every modifier on it. */
function readCallee(expression: ts.Expression): { name: string; modifiers: string[] } {
  const modifiers: string[] = [];
  let current = expression;
  while (!ts.isIdentifier(current)) {
    if (ts.isPropertyAccessExpression(current)) {
      modifiers.push(current.name.text);
      current = current.expression;
    } else if (ts.isCallExpression(current)) {
      current = current.expression;
    } else {
      return { name: '', modifiers };
    }
  }
  return { name: current.text, modifiers };
}
