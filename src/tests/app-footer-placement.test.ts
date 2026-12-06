import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { describe, it, expect } from 'vitest';

/**
 * The dashboard footer must be a direct child of the full-height app column (`.app-container`), under
 * the sidebar and content row. Placed inside the row it became a third column beside the content
 * (squeezed into the top-right corner), which the indentation of AppContent made easy to miss. Read
 * with the TypeScript parser, so the check follows the real JSX nesting rather than the indentation.
 */
const SOURCE = new URL('../app/AppContent.tsx', import.meta.url).pathname;

function className(node: ts.JsxElement): string {
  for (const attr of node.openingElement.attributes.properties) {
    if (!ts.isJsxAttribute(attr) || attr.name.getText() !== 'className' || !attr.initializer) continue;
    return attr.initializer.getText();
  }
  return '';
}

/** The JSX elements enclosing the in-app `<SiteFooter>`, innermost first. */
function footerAncestors(): ts.JsxElement[] {
  const file = ts.createSourceFile(SOURCE, readFileSync(SOURCE, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let found: ts.Node | undefined;
  const visit = (node: ts.Node) => {
    if (ts.isJsxSelfClosingElement(node) && node.tagName.getText() === 'SiteFooter') found = node;
    if (!found) ts.forEachChild(node, visit);
  };
  visit(file);
  const ancestors: ts.JsxElement[] = [];
  for (let node = found?.parent; node; node = node.parent) {
    if (ts.isJsxElement(node)) ancestors.push(node);
  }
  return ancestors;
}

describe('dashboard footer placement', () => {
  it('sits in the app column, not inside the sidebar and content row', () => {
    const [wrapper, column] = footerAncestors();
    expect(wrapper, 'the footer has its own desktop-only wrapper').toBeDefined();
    expect(className(wrapper)).toContain('md:block');
    expect(className(column)).toContain('app-container');
  });
});
