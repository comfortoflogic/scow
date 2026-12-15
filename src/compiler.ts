import { ast, list, field, lower, type Ast } from './compiler-lower.js';
/** Emit only the compiler's own plain plan records. JSON alone drops undefined
 * fields and the sign of zero. Quote every string, including path segments. */
function encode(value: unknown): string {
  if (value === undefined) return 'void 0';
  if (Object.is(value, -0)) return '-0';
  if (Array.isArray(value)) return '[' + value.map(encode).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    return (
      '{' +
      Object.entries(value)
        .map(([k, v]) => JSON.stringify(k) + ':' + encode(v))
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(value);
}
interface Edit {
  start: number;
  end: number;
  value: string;
}
/** The build host owns the Oxc parser and its native bindings. Read the
 * program only after diagnostics pass: Oxc may return a recovery tree. */
type OxcParseSync = (
  filename: string,
  source: string,
  options: { lang: 'js'; sourceType: 'module' },
) => { readonly errors: readonly unknown[]; readonly program: unknown };

/** Run after type removal. A host may keep the original .ts filename, so
 * select JavaScript grammar explicitly. The shared transform handles parser
 * exceptions, unsupported recipes and the no-import shortcut for both hosts. */
export function scowOxcCompiler(parseSync: OxcParseSync) {
  const compiler = scowCompiler();
  return {
    name: 'scow-oxc-compiler',
    enforce: compiler.enforce,
    transform(code: string, id: string) {
      return compiler.transform.call(
        {
          parse(source) {
            const result = parseSync(id, source, { lang: 'js', sourceType: 'module' });
            return result.errors.length ? null : result.program;
          },
        },
        code,
        id,
      );
    },
  };
}

/** A build-host plugin with no parser dependency. Conservatively skip a
 * binding throughout the module if its name occurs anywhere other than its
 * import and direct calls. This also covers nested shadowing and escapes. */
export function scowCompiler() {
  return {
    name: 'scow-compiler',
    enforce: 'post' as const,
    transform(this: { parse(code: string): unknown }, code: string, _id: string) {
      if (!code.includes('@comfortoflogic/scow')) return null;
      let root: unknown;
      try {
        root = this.parse(code);
      } catch {
        return null;
      }
      if (!ast(root) || root.type !== 'Program') return null;
      const names = new Set<string>();
      for (const imp of list(root.body)) {
        if (imp.type !== 'ImportDeclaration' || field(imp, 'source')?.value !== '@comfortoflogic/scow') continue;
        for (const s of list(imp.specifiers)) {
          if (s.type === 'ImportSpecifier' && field(s, 'imported')?.name === 'produce') names.add(field(s, 'local')!.name as string);
        }
      }
      if (!names.size) return null;
      const calls: Ast[] = [],
        blocked = new Set(),
        identifiers = new Set();
      let globalUndefined = true;
      function scan(node: Ast, parent?: Ast): void {
        if (node.type === 'Identifier') {
          identifiers.add(node.name);
          // A static member name does not reference a lexical binding. For
          // undefined, accept only reads in known operand positions anywhere
          // in this module. Any possible declaration forces recipe fallback.
          const member = parent?.type === 'MemberExpression' && !parent.computed && parent.property === node;
          if (
            node.name === 'undefined' &&
            !member &&
            !(parent?.type === 'AssignmentExpression' && parent.right === node) &&
            !(parent?.type === 'CallExpression' && list(parent.arguments).includes(node))
          )
            globalUndefined = false;
          if (!member && names.has(node.name as string) && parent?.type !== 'ImportSpecifier') {
            if (parent?.type === 'CallExpression' && parent.callee === node) calls.push(parent);
            else blocked.add(node.name);
          }
        }
        for (const value of Object.values(node)) {
          if (ast(value)) scan(value, node);
          else if (Array.isArray(value)) for (const nested of value) if (ast(nested)) scan(nested, node);
        }
      }
      scan(root);
      function fresh(stem: string): string {
        let name = stem;
        while (identifiers.has(name)) name += '_';
        identifiers.add(name);
        return name;
      }
      const run = fresh('__cowRun'),
        prepare = fresh('__cowPlan');
      const edits: Edit[] = [],
        sites: string[] = [];
      for (const call of calls) {
        // An enclosing transformed call retains the exact original base
        // expression. Overlapping replacements would corrupt that expression.
        if (edits.length && call.start < edits[edits.length - 1]!.end) continue;
        const callee = field(call, 'callee')!,
          args = list(call.arguments);
        if (blocked.has(callee.name) || call.optional || args.length !== 2 || args[0]!.type === 'SpreadElement') continue;
        const recipe = args[1]!,
          plan = lower(recipe, globalUndefined);
        if (!plan) continue;
        const encoded = encode(plan);
        if (encoded.length > 1_000_000) continue;
        const site = fresh('__cowSite' + sites.length);
        sites.push(site);
        const base = args[0]!;
        edits.push({
          start: call.start,
          end: call.end,
          value:
            run +
            '((' +
            code.slice(base.start, base.end) +
            '), (' +
            code.slice(recipe.start, recipe.end) +
            '), (' +
            site +
            ' ??= ' +
            prepare +
            '(' +
            encoded +
            ')))',
        });
      }
      if (!sites.length) return null;
      for (const edit of edits.sort((a, b) => b.start - a.start)) code = code.slice(0, edit.start) + edit.value + code.slice(edit.end);
      // A lazy hoisted var also works for top-level calls and cyclic imports.
      code +=
        '\nimport { executeCompiled as ' +
        run +
        ', preparePlan as ' +
        prepare +
        ' } from "@comfortoflogic/scow/compiled-runtime";\nvar ' +
        sites.join(', ') +
        ';\n';
      return { code, map: null };
    },
  };
}

// Existing build configurations can keep their named imports after switching the package specifier.
export { scowCompiler as secureCowCompiler, scowOxcCompiler as secureCowOxcCompiler };
