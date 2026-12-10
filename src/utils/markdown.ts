import { marked } from 'marked';
import DOMPurify from 'dompurify';
import katex from 'katex';
import { highlightCode } from './syntaxHighlight';

const renderer = new marked.Renderer();

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const FOLD_LINE_THRESHOLD = 24;

renderer.code = ({ text, lang }) => {
  const cleanLang = (lang || 'text').trim().split(/\s+/)[0] || 'text';
  const safeLang = escapeHtml(cleanLang);
  const encoded = encodeURIComponent(text);
  const lines = text.split('\n').length;
  const collapsible = lines > FOLD_LINE_THRESHOLD;
  const highlighted = highlightCode(text, cleanLang);
  const foldBtn = collapsible
    ? `<button type="button" data-toggle-code="true" class="aura-code-btn">展开全部</button>`
    : '';
  return (
    `<div class="aura-code-wrap"${collapsible ? ' data-collapsed="true"' : ''}>` +
      `<div class="aura-code-header">` +
        `<span class="aura-code-lang"><span>${safeLang}</span><span class="aura-code-lines">${lines} 行</span></span>` +
        `<span class="aura-code-actions">${foldBtn}<button type="button" data-copy-code="${encoded}" class="aura-code-btn">复制</button></span>` +
      `</div>` +
      `<pre><code>${highlighted}</code></pre>` +
    `</div>`
  );
};

const defaultTableRenderer = renderer.table.bind(renderer);
renderer.table = (token) => {
  const inner = defaultTableRenderer(token);
  return `<div class="aura-table-wrap">${inner}</div>`;
};

marked.setOptions({
  gfm: true,
  breaks: true,
  renderer
});

function renderCoreMarkdown(raw: string, allowMath: boolean): string {
  if (!raw) return '';

  // 先提取代码块保护，避免代码块里的 $ 被误当成公式
  const codePlaceholders: string[] = [];
  let text = raw.replace(/```[\s\S]*?```|`[^`\n]+`/g, (match) => {
    const idx = codePlaceholders.length;
    codePlaceholders.push(match);
    return `@@AURA_CODE_${idx}@@`;
  });

  const mathPlaceholders: string[] = [];
  if (allowMath) {
    // 处理块级公式 $$...$$ 与 \[...\]
    text = text.replace(/\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]/g, (_, m1, m2) => {
      const expr = (m1 ?? m2 ?? '').trim();
      try {
        const html = katex.renderToString(expr, { displayMode: true, throwOnError: false });
        const idx = mathPlaceholders.length;
        mathPlaceholders.push(html);
        return `@@AURA_MATH_${idx}@@`;
      } catch {
        return `$$${expr}$$`;
      }
    });

    // 处理行内公式 \(...\) 或单行紧贴字符的 $...$
    text = text.replace(/\\\((.+?)\\\)|(?<!\$)\$(?!\s)([^$\n]+?)(?<!\s)\$(?!\$)/g, (full, m1, m2) => {
      const expr = (m1 ?? m2 ?? '').trim();
      if (!expr || /^\d+(\.\d+)?$/.test(expr)) return full;
      try {
        const html = katex.renderToString(expr, { displayMode: false, throwOnError: false });
        const idx = mathPlaceholders.length;
        mathPlaceholders.push(html);
        return `@@AURA_MATH_${idx}@@`;
      } catch {
        return full;
      }
    });
  }

  // 还原代码块后交由 marked 解析
  text = text.replace(/@@AURA_CODE_(\d+)@@/g, (_, idx) => codePlaceholders[Number(idx)] ?? '');

  let parsed = marked.parse(text, { async: false }) as string;

  // 还原已安全渲染的 KaTeX HTML
  if (mathPlaceholders.length) {
    parsed = parsed.replace(/@@AURA_MATH_(\d+)@@/g, (_, idx) => mathPlaceholders[Number(idx)] ?? '');
  }

  return DOMPurify.sanitize(parsed, {
    ADD_ATTR: ['data-copy-code', 'data-toggle-code', 'data-collapsed', 'target', 'rel', 'style', 'aria-hidden'],
    ADD_TAGS: ['math', 'semantics', 'mrow', 'mi', 'mo', 'mn', 'msup', 'msub', 'mfrac', 'annotation']
  });
}

/**
 * 渲染完整 Markdown + 语法高亮 + KaTeX 公式（静止态）
 */
export function renderRichMarkdown(raw: string): string {
  return renderCoreMarkdown(raw, true);
}

/**
 * 流式输出期间的平稳实时 Markdown 渲染：
 * 自动补齐尚未闭合的代码围栏（```）与行内反引号，避免流式输出先显示纯文本、结束时突然跳变。
 */
export function renderStreamingMarkdown(raw: string): string {
  if (!raw) return '';
  let balanced = raw;

  // 检测是否存在未闭合的围栏代码块 ```
  const fenceMatches = balanced.match(/(^|\n)[ \t]*```/g);
  const openFence = Boolean(fenceMatches && fenceMatches.length % 2 === 1);
  if (openFence) {
    balanced += '\n```';
  } else {
    // 非围栏状态下，若最后一行有未闭合的单个行内反引号，则临时闭合
    const lastLineIdx = balanced.lastIndexOf('\n') + 1;
    const tail = balanced.slice(lastLineIdx);
    const singleTicks = (tail.match(/`/g) || []).length;
    if (singleTicks % 2 === 1) {
      balanced += '`';
    }
  }

  // 流式期间仅在所有 $$ 已闭合时渲染公式，避免半截公式闪烁
  const displayDollarCount = (balanced.match(/\$\$/g) || []).length;
  const allowMath = displayDollarCount % 2 === 0;
  return renderCoreMarkdown(balanced, allowMath);
}
