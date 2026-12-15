import type { Instruction, Plan, Step } from './compiled-runtime.js';

export interface Ast {
  type: string;
  start: number;
  end: number;
  [field: string]: unknown;
}
export function ast(value: unknown): value is Ast {
  return typeof value === 'object' && value !== null && typeof (value as Ast).type === 'string';
}
export function list(value: unknown): Ast[] {
  return Array.isArray(value) ? value.filter(ast) : [];
}
export function field(node: Ast, key: string): Ast | undefined {
  const v = node[key];
  return ast(v) ? v : undefined;
}
const forbidden = new Set(['__proto__', 'prototype', 'constructor']);
function path(node: Ast | undefined, draft: string): string[] | undefined {
  const keys: string[] = [];
  while (node?.type === 'MemberExpression' && !node.optional) {
    const property = field(node, 'property');
    const key = node.computed ? (property?.type === 'Literal' ? property.value : undefined) : property?.name;
    if (
      (typeof key !== 'string' && typeof key !== 'number') ||
      forbidden.has(String(key)) ||
      String(key).length > 1_000_000 ||
      keys.length >= 128
    )
      return;
    keys.unshift(String(key));
    node = field(node, 'object');
  }
  return node?.type === 'Identifier' && node.name === draft ? keys : undefined;
}
function instruction(stmt: Ast | undefined, name: string, globalUndefined: boolean): Instruction | undefined {
  if (stmt?.type === 'BlockStatement') {
    const stmts = list(stmt.body);
    if (stmts.length !== 1) return;
    stmt = stmts[0];
  }
  if (stmt?.type !== 'ExpressionStatement') return;
  const e = field(stmt, 'expression');
  if (!e) return;
  // An expression statement discards both the prefix and postfix result.
  if (e.type === 'UpdateExpression' && e.operator === '++') {
    const keys = path(field(e, 'argument'), name);
    if (keys?.length) return { op: 'increment', path: keys };
    return;
  }
  // The numeric fast path is identical to ++. For strings and other operands
  // the existing guard invokes the original += recipe, preserving coercion.
  if (e.type === 'AssignmentExpression' && e.operator === '+=') {
    const right = field(e, 'right');
    const keys = path(field(e, 'left'), name);
    if (keys?.length && right?.type === 'Literal' && right.value === 1) return { op: 'increment', path: keys };
    return;
  }
  if (e.type === 'UnaryExpression' && e.operator === 'delete') {
    const keys = path(field(e, 'argument'), name);
    if (keys?.length) return { op: 'delete', path: keys };
    return;
  }
  let keys: string[] | undefined, operand: Ast | undefined, op: 'push' | 'set';
  if (e.type === 'AssignmentExpression' && e.operator === '=') {
    keys = path(field(e, 'left'), name);
    if (!keys?.length) return;
    operand = field(e, 'right');
    op = 'set';
  } else if (e.type === 'CallExpression' && !e.optional) {
    const call = field(e, 'callee');
    if (call?.type !== 'MemberExpression' || call.computed || call.optional) return;
    keys = path(field(call, 'object'), name);
    if (!keys) return;
    const method = field(call, 'property')?.name,
      args = list(e.arguments);
    if ((method === 'pop' || method === 'shift') && !args.length) return { op: method, path: keys };
    if (method !== 'push' || args.length !== 1) return;
    operand = args[0];
    op = 'push';
  } else return;
  const value = operand?.value;
  if (globalUndefined && operand?.type === 'Identifier' && operand.name === 'undefined') return { op, path: keys, value: undefined };
  if (operand?.type === 'UnaryExpression' && operand.operator === '-') {
    const arg = field(operand, 'argument');
    if (arg?.type === 'Literal' && typeof arg.value === 'number' && Number.isFinite(arg.value))
      return { op, path: keys, value: -arg.value };
  }
  if (
    operand?.type === 'Literal' &&
    (value === null ||
      typeof value === 'boolean' ||
      (typeof value === 'string' && value.length <= 1_000_000) ||
      (typeof value === 'number' && Number.isFinite(value) && !Object.is(value, -0)))
  )
    return { op, path: keys, value };
}
function block(stmt: Ast | undefined, name: string, globalUndefined: boolean): Step | undefined {
  const statements = stmt?.type === 'BlockStatement' ? list(stmt.body) : [];
  if (statements.length <= 1) return instruction(stmt, name, globalUndefined);
  const writes: Instruction[] = [];
  for (const s of statements) {
    const write = instruction(s, name, globalUndefined);
    if (write?.op !== 'set') return;
    writes.push(write);
  }
  return { op: 'batch', writes };
}
export function lower(fn: Ast, globalUndefined: boolean): Plan | undefined {
  if (!['ArrowFunctionExpression', 'FunctionExpression'].includes(fn.type) || fn.async || fn.generator) return;
  const params = list(fn.params),
    body = field(fn, 'body');
  if (params.length !== 1 || params[0]?.type !== 'Identifier' || body?.type !== 'BlockStatement') return;
  const name = params[0].name as string,
    stmts = list(body.body);
  if (!stmts.length) return;
  const first = stmts[0]!;
  if (stmts.length !== 1 || first.type !== 'IfStatement') {
    const yes = block(body, name, globalUndefined);
    return yes ? { yes } : undefined;
  }
  const test = path(field(first, 'test'), name),
    yes = block(field(first, 'consequent'), name, globalUndefined);
  if (!test || !yes || yes.op === 'shift') return;
  const alternate = field(first, 'alternate');
  if (!alternate) return { test, yes };
  const no = block(alternate, name, globalUndefined);
  return no && no.op !== 'shift' ? { test, yes, no } : undefined;
}
