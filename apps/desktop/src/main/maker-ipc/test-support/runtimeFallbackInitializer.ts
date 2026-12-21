import { readFileSync } from 'node:fs';
import ts from 'typescript';

// 只提取恢复事务，避免相邻 IPC 注册代码改变后连带执行其他逻辑。
export function runtimeFallbackInitializer(): string {
  const source = ts.createSourceFile('register.ts',
    readFileSync(new URL('../register.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true);
  const init = ts.forEachChild(source, function visit(node): ts.Expression | undefined {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'maybeApplySessionRuntimeFallback') {
      return node.initializer;
    }
    return ts.forEachChild(node, visit);
  });
  if (!init) throw new Error('未找到会话恢复事务，无法执行回归用例');
  return init.getText(source);
}
