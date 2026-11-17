import ts from "typescript";
import type { SourceLocation } from "../../shared/graph.ts";
import type { RepositoryPathType } from "./repository-context.ts";

export interface ExtractedSymbol {
  name: string;
  kind: "function" | "class" | "interface" | "type" | "variable";
  location: SourceLocation;
}

export interface ExtractedImport {
  specifier: string;
  resolvedPath: string | null;
  location: SourceLocation;
}

export interface FileStaticAnalysis {
  path: string;
  lineCount: number;
  imports: ExtractedImport[];
  symbols: ExtractedSymbol[];
}

const TS_JS_FILE = /\.(?:[cm]?[jt]sx?)$/i;
const TS_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];

function scriptKindForPath(filePath: string): ts.ScriptKind {
  if (/\.tsx$/i.test(filePath)) return ts.ScriptKind.TSX;
  if (/\.jsx$/i.test(filePath)) return ts.ScriptKind.JSX;
  if (/\.(?:mjs|cjs|js)$/i.test(filePath)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function dirnamePosix(filePath: string): string {
  const idx = filePath.lastIndexOf("/");
  return idx === -1 ? "" : filePath.slice(0, idx);
}

function joinPosix(base: string, rel: string): string | null {
  const parts = base ? base.split("/") : [];
  for (const part of rel.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  return parts.join("/");
}

function resolveImportPath(
  fromPath: string,
  specifier: string,
  blobs: ReadonlySet<string>,
): string | null {
  let candidateBase: string | null = null;
  if (specifier.startsWith(".")) {
    candidateBase = joinPosix(dirnamePosix(fromPath), specifier);
  } else {
    const alias = /^[~@#]\/(.+)$/.exec(specifier)?.[1];
    if (alias) {
      candidateBase = blobs.has(alias) ? alias : `src/${alias}`;
    }
  }
  if (!candidateBase) return null;

  if (blobs.has(candidateBase)) return candidateBase;

  // Handle TypeScript ESM `.js` import pointing to `.ts`/`.tsx`
  const swapped = candidateBase.replace(/\.(m|c)?js(x?)$/i, (_, kind = "", x) =>
    kind ? `.${kind}ts` : `.ts${x}`,
  );
  if (swapped !== candidateBase && blobs.has(swapped)) return swapped;

  for (const ext of TS_EXTENSIONS) {
    if (blobs.has(`${candidateBase}${ext}`)) return `${candidateBase}${ext}`;
  }
  for (const ext of TS_EXTENSIONS) {
    if (blobs.has(`${candidateBase}/index${ext}`)) return `${candidateBase}/index${ext}`;
  }
  return null;
}

function hasExportModifier(node: ts.Node): boolean {
  if (!ts.canHaveModifiers(node)) return false;
  const modifiers = ts.getModifiers(node);
  return Boolean(
    modifiers?.some((mod) => mod.kind === ts.SyntaxKind.ExportKeyword),
  );
}

function lineSpan(
  sourceFile: ts.SourceFile,
  node: ts.Node,
  filePath: string,
): SourceLocation {
  const start = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
  const end = sourceFile.getLineAndCharacterOfPosition(node.getEnd());
  return {
    path: filePath,
    startLine: start.line + 1,
    endLine: Math.max(start.line + 1, end.line + 1),
  };
}

/**
 * Parses a TypeScript/JavaScript source file with the TypeScript Compiler API
 * to extract exact line-ranged imports and exported declarations.
 */
export function analyzeTsJsFile(
  filePath: string,
  content: string,
  pathTypes: ReadonlyMap<string, RepositoryPathType>,
): FileStaticAnalysis {
  const lineCount = content === "" ? 0 : content.split("\n").length;
  if (!TS_JS_FILE.test(filePath)) {
    return { path: filePath, lineCount, imports: [], symbols: [] };
  }

  const blobs = new Set<string>();
  for (const [p, kind] of pathTypes) {
    if (kind === "blob") blobs.add(p);
  }

  const sourceFile = ts.createSourceFile(
    filePath,
    content,
    ts.ScriptTarget.ES2024,
    true,
    scriptKindForPath(filePath),
  );

  const imports: ExtractedImport[] = [];
  const symbols: ExtractedSymbol[] = [];

  for (const stmt of sourceFile.statements) {
    if (
      ts.isImportDeclaration(stmt) &&
      ts.isStringLiteral(stmt.moduleSpecifier)
    ) {
      const specifier = stmt.moduleSpecifier.text;
      imports.push({
        specifier,
        resolvedPath: resolveImportPath(filePath, specifier, blobs),
        location: lineSpan(sourceFile, stmt, filePath),
      });
    } else if (
      ts.isExportDeclaration(stmt) &&
      stmt.moduleSpecifier &&
      ts.isStringLiteral(stmt.moduleSpecifier)
    ) {
      const specifier = stmt.moduleSpecifier.text;
      imports.push({
        specifier,
        resolvedPath: resolveImportPath(filePath, specifier, blobs),
        location: lineSpan(sourceFile, stmt, filePath),
      });
    } else if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      if (hasExportModifier(stmt) || symbols.length < 8) {
        symbols.push({
          name: stmt.name.text,
          kind: "function",
          location: lineSpan(sourceFile, stmt, filePath),
        });
      }
    } else if (ts.isClassDeclaration(stmt) && stmt.name) {
      symbols.push({
        name: stmt.name.text,
        kind: "class",
        location: lineSpan(sourceFile, stmt, filePath),
      });
    } else if (ts.isInterfaceDeclaration(stmt) && hasExportModifier(stmt)) {
      symbols.push({
        name: stmt.name.text,
        kind: "interface",
        location: lineSpan(sourceFile, stmt, filePath),
      });
    } else if (ts.isTypeAliasDeclaration(stmt) && hasExportModifier(stmt)) {
      symbols.push({
        name: stmt.name.text,
        kind: "type",
        location: lineSpan(sourceFile, stmt, filePath),
      });
    } else if (ts.isVariableStatement(stmt) && hasExportModifier(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) {
          symbols.push({
            name: decl.name.text,
            kind: "variable",
            location: lineSpan(sourceFile, stmt, filePath),
          });
        }
      }
    }
  }

  return { path: filePath, lineCount, imports, symbols };
}
