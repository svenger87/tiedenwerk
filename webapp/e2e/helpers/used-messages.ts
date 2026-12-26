import ts from "typescript";
import { parse } from "./import-graph";
import { join } from "node:path";

const ROOT = join(__dirname, "../..");
const used = new Map<string, string[]>();

/**
 * The message paths a source file may look up: `settings.pocketMoney.save`
 * for a literal key, everything under the last fixed part for a built one,
 * and the whole namespace as soon as the translator is handed on to
 * something else.
 */
export function usedMessages(file: string): string[] {
  const known = used.get(file);
  if (known) return known;
  const { source } = parse(join(ROOT, file));
  const paths = new Set<string>();
  const at = (namespace: string, key: string) => paths.add([namespace, key].filter(Boolean).join("."));

  const translatorNamespace = (node: ts.Expression | undefined): string | null => {
    if (!node || !ts.isCallExpression(node) || !ts.isIdentifier(node.expression) || node.expression.text !== "useTranslations") return null;
    const [namespace] = node.arguments;
    if (!namespace) return "";
    return ts.isStringLiteralLike(namespace) ? namespace.text : "";
  };

  /** Every use of `name` inside `scope`, as the paths it may read. */
  const collect = (scope: ts.Node, declaration: ts.Identifier, namespace: string) => {
    const visit = (node: ts.Node) => {
      if (ts.isIdentifier(node) && node !== declaration && node.text === declaration.text && isReference(node)) {
        const parent = node.parent;
        const call = ts.isCallExpression(parent) && parent.expression === node
          ? parent
          : ts.isPropertyAccessExpression(parent) && parent.expression === node && ts.isCallExpression(parent.parent) && parent.parent.expression === parent
            ? parent.parent
            : null;
        for (const key of call ? keysOf(call.arguments[0]) : [""]) at(namespace, key);
      }
      ts.forEachChild(node, visit);
    };
    visit(scope);
  };

  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const namespace = translatorNamespace(node.initializer);
      if (namespace !== null) {
        let scope: ts.Node = node;
        while (scope.parent && !ts.isBlock(scope) && !ts.isSourceFile(scope)) scope = scope.parent;
        collect(scope, node.name, namespace);
      }
    } else if (ts.isCallExpression(node) && !ts.isVariableDeclaration(node.parent)) {
      const namespace = translatorNamespace(node);
      if (namespace !== null) at(namespace, "");
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  const result = [...paths];
  used.set(file, result);
  return result;
}

function isReference(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent)) return parent.expression === node;
  if (ts.isPropertyAssignment(parent)) return parent.initializer === node;
  if (ts.isJsxAttribute(parent)) return false;
  // `[open, t]` after an effect or a memo names it without reading a message.
  if (ts.isArrayLiteralExpression(parent) && ts.isCallExpression(parent.parent) && parent.parent.arguments.at(-1) === parent) return false;
  return true;
}

/** `["a.b"]` for a literal, `["a"]` for `a.${x}`, both arms of a condition, `[""]` for anything else. */
function keysOf(node: ts.Expression | undefined): string[] {
  if (!node) return [""];
  if (ts.isAsExpression(node) || ts.isParenthesizedExpression(node)) return keysOf(node.expression);
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isConditionalExpression(node)) return [...keysOf(node.whenTrue), ...keysOf(node.whenFalse)];
  if (ts.isTemplateExpression(node)) {
    const fixed = node.head.text;
    return [fixed.includes(".") ? fixed.slice(0, fixed.lastIndexOf(".")) : ""];
  }
  return [""];
}
