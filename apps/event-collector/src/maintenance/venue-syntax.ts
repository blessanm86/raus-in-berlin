import { parse } from 'acorn';
/** Syntax-only supported-format checks, not the security boundary. Candidate execution still requires verified OS isolation. */
export function assertVenueParser(code: string) {
  if (code.includes('\r') || code.startsWith('\uFEFF'))
    throw Error('Use UTF-8 source with LF line endings and no BOM');
  const comments: string[] = [];
  const program = parse(code, {
    ecmaVersion: 2023,
    sourceType: 'module',
    onComment: (_block, text) => comments.push(text),
  }) as unknown as { body: Record<string, unknown>[] };
  if (comments.some((c) => /@ts-(?:nocheck|ignore|expect-error)\b/.test(c)))
    throw Error('Compiler suppression is not supported');
  let exported = 0;
  const staticValue = (raw: unknown): boolean => {
    if (!raw || typeof raw !== 'object') return false;
    const n = raw as Record<string, unknown>;
    if (
      n.type === 'Literal' ||
      n.type === 'ArrowFunctionExpression' ||
      n.type === 'FunctionExpression'
    )
      return true;
    if (n.type === 'ArrayExpression')
      return (n.elements as unknown[]).every((v) => v === null || staticValue(v));
    if (n.type === 'ObjectExpression')
      return (n.properties as Record<string, unknown>[]).every(
        (p) => p.type === 'Property' && !p.computed && !p.method && staticValue(p.value),
      );
    if (n.type === 'UnaryExpression')
      return ['-', '+', '!', '~', 'void'].includes(String(n.operator)) && staticValue(n.argument);
    return false;
  };
  for (const node of program.body) {
    if (node.type === 'ExportNamedDeclaration') {
      const declaration = node.declaration as Record<string, unknown> | null;
      if (
        node.source ||
        !declaration ||
        declaration.type !== 'FunctionDeclaration' ||
        (declaration.id as { name?: string })?.name !== 'transition'
      )
        throw Error('Export only the transition function');
      exported++;
    } else if (node.type === 'FunctionDeclaration') {
    } else if (
      node.type === 'VariableDeclaration' &&
      node.kind === 'const' &&
      (node.declarations as Record<string, unknown>[]).every(
        (d) => (d.id as { type: string }).type === 'Identifier' && staticValue(d.init),
      )
    ) {
    } else throw Error('Module initialization must be static declarations');
  }
  if (exported !== 1) throw Error('One transition export is required');
  const forbidden = new Set([
    'eval',
    'Function',
    'globalThis',
    'global',
    'process',
    'require',
    'module',
    'exports',
    'fetch',
    'XMLHttpRequest',
    'WebSocket',
    'Worker',
    'SharedWorker',
    'WebAssembly',
    'Reflect',
    'Proxy',
  ]);
  function visit(value: unknown) {
    if (Array.isArray(value)) {
      for (const child of value) visit(child);
      return;
    }
    if (!value || typeof value !== 'object') return;
    const node = value as Record<string, unknown>;
    if (
      [
        'ImportDeclaration',
        'ImportExpression',
        'ExportAllDeclaration',
        'ExportDefaultDeclaration',
        'ThisExpression',
        'MetaProperty',
        'ClassDeclaration',
        'ClassExpression',
        'WithStatement',
      ].includes(String(node.type))
    )
      throw Error('Unsupported external or ambient capability');
    if (node.type === 'Identifier' && forbidden.has(String(node.name)))
      throw Error('Ambient capability is not part of the generated format');
    if (node.type === 'MemberExpression') {
      const prop = node.property as Record<string, unknown>;
      const name =
        prop.type === 'Identifier' && !node.computed
          ? prop.name
          : prop.type === 'Literal'
            ? prop.value
            : null;
      if (
        [
          'constructor',
          '__proto__',
          'prototype',
          'getPrototypeOf',
          'setPrototypeOf',
          'getOwnPropertyDescriptor',
          'getOwnPropertyDescriptors',
        ].includes(String(name))
      )
        throw Error('Prototype/introspection is not supported');
      if (
        (name === 'random' && (node.object as { name?: string }).name === 'Math') ||
        (name === 'now' && (node.object as { name?: string }).name === 'Date')
      )
        throw Error('Use frozen reference time and deterministic data');
    }
    if (
      node.type === 'NewExpression' &&
      (node.callee as { name?: string }).name === 'Date' &&
      (node.arguments as unknown[]).length === 0
    )
      throw Error('Use frozen reference time');
    for (const [key, child] of Object.entries(node))
      if (!['start', 'end', 'loc', 'range'].includes(key)) visit(child);
  }
  visit(program);
}
