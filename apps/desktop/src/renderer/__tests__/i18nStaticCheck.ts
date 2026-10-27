import * as ts from 'typescript';

export interface TranslationSource {
  file: string;
  text: string;
}

interface TranslationLocation {
  file: string;
  line: number;
}

export interface TranslationUse extends TranslationLocation {
  namespace: string;
  key: string;
  hasDefault: boolean;
}

export interface TranslationScan {
  uses: TranslationUse[];
  unresolved: (TranslationLocation & { reason: string })[];
}

interface Translator {
  namespace: string | undefined;
  keyPrefix: string | undefined;
}

export interface TranslationResources {
  [locale: string]: { [namespace: string]: unknown };
}

/** 只解析本文件的静态绑定；参数、跨文件 wrapper 与动态选项明确留下未解析记录。 */
export function scanTranslations(
  sources: TranslationSource[],
  defaultNamespace: string,
): TranslationScan {
  const files = new Map(
    sources.map(({ file, text }) => {
      const name = file.replaceAll('\\', '/');
      return [
        name,
        ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX),
      ];
    }),
  );
  const options: ts.CompilerOptions = { noLib: true, noResolve: true, types: [] };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = (name) => files.get(name);
  const checker = ts.createProgram([...files.keys()], options, host).getTypeChecker();
  const result: TranslationScan = { uses: [], unresolved: [] };
  const declaration = (node: ts.Node) => checker.getSymbolAtLocation(node)?.declarations?.[0];

  function constant(node: ts.Expression, depth = 0): ts.Expression {
    if (depth > 8) return node;
    if (
      ts.isAsExpression(node) ||
      ts.isParenthesizedExpression(node) ||
      ts.isSatisfiesExpression(node)
    )
      return constant(node.expression, depth + 1);
    const decl = ts.isIdentifier(node) ? declaration(node) : undefined;
    if (
      decl &&
      ts.isVariableDeclaration(decl) &&
      decl.initializer &&
      ts.isVariableDeclarationList(decl.parent) &&
      decl.parent.flags & ts.NodeFlags.Const
    )
      return constant(decl.initializer, depth + 1);
    return node;
  }
  function literal(node: ts.Expression | undefined): string | undefined {
    if (!node) return undefined;
    const value = constant(node);
    return ts.isStringLiteralLike(value) ? value.text : undefined;
  }
  function properties(node: ts.Expression | undefined): Map<string, ts.Expression> | undefined {
    if (!node) return new Map();
    const value = constant(node);
    if (!ts.isObjectLiteralExpression(value)) return undefined;
    const entries = new Map<string, ts.Expression>();
    for (const prop of value.properties) {
      if (ts.isShorthandPropertyAssignment(prop)) {
        entries.set(prop.name.text, prop.name);
        continue;
      }
      if (!ts.isPropertyAssignment(prop) || ts.isComputedPropertyName(prop.name)) return undefined;
      entries.set(prop.name.text, prop.initializer);
    }
    return entries;
  }
  function imported(node: ts.Node): { module: string; name: string } | undefined {
    const decl = declaration(node);
    if (!decl || (!ts.isImportSpecifier(decl) && !ts.isImportClause(decl))) return undefined;
    let parent: ts.Node = decl;
    while (!ts.isImportDeclaration(parent)) parent = parent.parent;
    if (!ts.isStringLiteral(parent.moduleSpecifier)) return undefined;
    return {
      module: parent.moduleSpecifier.text,
      name: ts.isImportSpecifier(decl) ? (decl.propertyName ?? decl.name).text : 'default',
    };
  }
  function isHook(call: ts.CallExpression): boolean {
    const binding = imported(call.expression);
    return binding?.module === 'react-i18next' && binding.name === 'useTranslation';
  }
  function hookForBinding(
    decl: ts.Node | undefined,
    property: string,
  ): ts.CallExpression | undefined {
    if (!decl || !ts.isBindingElement(decl)) return undefined;
    const pattern = decl.parent;
    const matches = ts.isObjectBindingPattern(pattern)
      ? (decl.propertyName ?? decl.name).getText() === property
      : ts.isArrayBindingPattern(pattern) &&
        pattern.elements.indexOf(decl) === (property === 't' ? 0 : 1);
    const owner = pattern.parent;
    if (!matches || !ts.isVariableDeclaration(owner) || !owner.initializer) return undefined;
    if (!ts.isVariableDeclarationList(owner.parent) || !(owner.parent.flags & ts.NodeFlags.Const))
      return undefined;
    const call = constant(owner.initializer);
    return ts.isCallExpression(call) && isHook(call) ? call : undefined;
  }
  function isI18n(node: ts.Expression): boolean {
    const binding = imported(node);
    if (
      binding &&
      ['default', 'i18n'].includes(binding.name) &&
      (binding.module === 'i18next' || /(?:^|\/)i18n(?:\/index)?$/.test(binding.module))
    )
      return true;
    return hookForBinding(declaration(node), 'i18n') !== undefined;
  }
  function translator(node: ts.Expression, depth = 0): Translator | undefined {
    if (depth > 8) return undefined;
    if (ts.isPropertyAccessExpression(node) && node.name.text === 't' && isI18n(node.expression))
      return { namespace: defaultNamespace, keyPrefix: '' };
    const binding = imported(node);
    if (binding?.module === 'i18next' && binding.name === 't')
      return { namespace: defaultNamespace, keyPrefix: '' };
    const decl = declaration(node);
    const hook = hookForBinding(decl, 't');
    if (hook) {
      const argument = hook.arguments[0];
      const value = argument && constant(argument);
      const namespace =
        !value || (ts.isIdentifier(value) && value.text === 'undefined')
          ? defaultNamespace
          : literal(ts.isArrayLiteralExpression(value) ? value.elements[0] : value);
      const opts = properties(hook.arguments[1]);
      if (opts?.has('i18n')) return { namespace: undefined, keyPrefix: undefined };
      return {
        namespace: opts && !opts.has('nsMode') ? namespace : undefined,
        keyPrefix: opts ? (opts.has('keyPrefix') ? literal(opts.get('keyPrefix')) : '') : undefined,
      };
    }
    if (ts.isIdentifier(node)) {
      const value = constant(node);
      if (value !== node) return translator(value, depth + 1);
    }
    return undefined;
  }
  function visit(node: ts.Node, source: ts.SourceFile): void {
    if (ts.isCallExpression(node)) {
      const binding = translator(node.expression);
      const candidate =
        binding ||
        (ts.isIdentifier(node.expression) && node.expression.text === 't') ||
        (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 't');
      if (candidate) {
        const location = {
          file: source.fileName,
          line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
        };
        const unresolved = (reason: string) => result.unresolved.push({ ...location, reason });
        const key = literal(node.arguments[0]);
        const positionalDefault = literal(node.arguments[1]);
        const opts = properties(node.arguments[positionalDefault === undefined ? 1 : 2]);
        if (!binding) unresolved('翻译函数绑定未知（参数、wrapper 或同名函数）');
        else if (key === undefined) unresolved('动态 key');
        else if (!opts || opts.has('keySeparator') || opts.has('nsSeparator'))
          unresolved('动态或不支持的选项');
        else {
          const prefix = opts.has('keyPrefix') ? literal(opts.get('keyPrefix')) : binding.keyPrefix;
          const ns = opts.has('ns') ? literal(opts.get('ns')) : binding.namespace;
          // getFixedT 先应用 keyPrefix；带前缀又写 ns:key 的组合不猜测其运行时语义。
          const colon = key.indexOf(':');
          const namespace = colon >= 0 ? key.slice(0, colon) : ns;
          if (
            prefix === undefined ||
            !namespace ||
            (prefix && colon >= 0) ||
            (opts.has('ns') && ns === undefined)
          )
            unresolved('namespace 或 keyPrefix 无法确定');
          else
            result.uses.push({
              ...location,
              namespace,
              key: colon >= 0 ? key.slice(colon + 1) : prefix ? `${prefix}.${key}` : key,
              hasDefault:
                positionalDefault !== undefined || literal(opts.get('defaultValue')) !== undefined,
            });
        }
      }
    }
    ts.forEachChild(node, (child) => visit(child, source));
  }
  for (const source of files.values()) visit(source, source);
  return result;
}

const PLURAL_SUFFIXES = ['_zero', '_one', '_two', '_few', '_many', '_other'];

function present(tree: unknown, key: string): boolean {
  const parts = key.split('.');
  let current = tree;
  for (let index = 0; index < parts.length; index++) {
    if (!current || typeof current !== 'object') return false;
    const record = current as Record<string, unknown>;
    const part = parts[index];
    if (!(part in record))
      return (
        index === parts.length - 1 &&
        PLURAL_SUFFIXES.some((suffix) => typeof record[part + suffix] === 'string')
      );
    current = record[part];
  }
  return typeof current === 'string';
}

/** 只查调用指定且运行时注册的 namespace；其他词典中有同名键不能代替。 */
export function missingTranslations(
  scan: TranslationScan,
  resources: TranslationResources,
  registeredNamespaces: readonly string[],
): string[] {
  const failures = new Set<string>();
  for (const use of scan.uses) {
    if (use.hasDefault) continue;
    const missing = Object.keys(resources).filter(
      (locale) =>
        !registeredNamespaces.includes(use.namespace) ||
        !present(resources[locale][use.namespace], use.key),
    );
    if (missing.length)
      failures.add(`${use.namespace}:${use.key} → missing in [${missing.join(', ')}]`);
  }
  return [...failures].sort();
}
