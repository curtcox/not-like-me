import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = process.argv[2] ?? fileURLToPath(new URL("../", import.meta.url));
const playgroundQueries = new Set(["assess", "replayWithSummary"]);

function checkFile(file, rule) {
  const source = ts.createSourceFile(file, readFileSync(resolve(root, file), "utf8"), ts.ScriptTarget.Latest, true);
  function visit(node) {
    const message = rule(node);
    if (message) {
      const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
      console.error(`${file}:${line + 1}:${character + 1} ${message}`);
      process.exitCode = 1;
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}

for (const file of readdirSync(resolve(root, "site"), { recursive: true })) {
  if (!file.endsWith(".mjs")) continue;
  checkFile(`site/${file}`, node => {
    if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)
        || !node.moduleSpecifier.text.startsWith("./lib/")) return;
    const bindings = node.importClause?.namedBindings;
    if (node.moduleSpecifier.text !== "./lib/index.js" || node.importClause?.name !== undefined
        || !bindings || !ts.isNamedImports(bindings)
        || bindings.elements.some(binding => !playgroundQueries.has((binding.propertyName ?? binding.name).text))) {
      return "Playground code must use the public assessment and full replay queries for history.";
    }
  });
}

checkFile("src/index.ts", node => {
  if (ts.isFunctionDeclaration(node) && node.type?.getText() === "CurrentSummary"
      && node.body?.statements.some(statement => ts.isReturnStatement(statement)
        && statement.expression && ts.isObjectLiteralExpression(statement.expression))) {
    return "Public API functions must delegate summary construction to its owning module.";
  }
});

checkFile("src/policy.ts", node => {
  if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.QuestionQuestionToken) return;
  const { left, right } = node;
  if (ts.isPropertyAccessExpression(left) && ts.isPropertyAccessExpression(right) && left.name.text === right.name.text) {
    return "Resolve scalar policy precedence once over the declared fields.";
  }
});
