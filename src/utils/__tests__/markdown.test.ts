// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { renderRichMarkdown, renderStreamingMarkdown } from '../markdown';
import { highlightCode } from '../syntaxHighlight';

describe('syntaxHighlight & markdown rendering', () => {
  it('highlights TypeScript keywords, strings, and comments safely', () => {
    const html = highlightCode('const msg = "<script>"; // note', 'ts');
    expect(html).toContain('tok-kw');
    expect(html).toContain('tok-str');
    expect(html).toContain('tok-comment');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });

  it('highlights JSON keys and values cleanly', () => {
    const html = highlightCode('{"name": "Aura", "ok": true, "count": 3}', 'json');
    expect(html).toContain('tok-prop');
    expect(html).toContain('tok-str');
    expect(html).toContain('tok-kw');
    expect(html).toContain('tok-num');
  });

  it('renders streaming Markdown smoothly even with unclosed code fence', () => {
    const partial = '这里是一段示例：\n```ts\nconst answer = 42;';
    const html = renderStreamingMarkdown(partial);
    expect(html).toContain('aura-code-wrap');
    expect(html).toContain('tok-kw');
    expect(html).toContain('42');
    expect(html).not.toContain('```');
  });

  it('adds collapse controls for long code blocks (> 24 lines)', () => {
    const longCode = Array.from({ length: 30 }, (_, i) => `const line${i} = ${i};`).join('\n');
    const html = renderRichMarkdown('```ts\n' + longCode + '\n```');
    expect(html).toContain('data-collapsed="true"');
    expect(html).toContain('data-toggle-code="true"');
    expect(html).toContain('30 行');
  });

  it('sanitizes XSS payloads while preserving code copy attributes', () => {
    const html = renderRichMarkdown('<img src=x onerror=alert(1)> **安全**\n```js\nconst a = 1;\n```');
    expect(html).not.toContain('onerror');
    expect(html).toContain('<strong>安全</strong>');
    expect(html).toContain('data-copy-code');
  });
});
