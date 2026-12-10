import { marked } from 'marked';
import DOMPurify from 'dompurify';
import katex from 'katex';

// 配置 marked：代码块带复制头部，表格套横向滚动防撑破容器
const renderer = new marked.Renderer();

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

renderer.code = ({ text, lang }) => {
  const safeLang = escapeHtml((lang || 'text').trim());
  const encoded = encodeURIComponent(text);
  return `<div class="aura-code-wrap"><div class="aura-code-header"><span>${safeLang}</span><button type="button" data-copy-code="${encoded}" class="px-2 py-1 rounded hover:bg-white/10 active:opacity-70 text-xs">复制代码</button></div><pre><code>${escapeHtml(text)}</code></pre></div>`;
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

/**
 * 渲染完整 Markdown + KaTeX 公式（在消息完成或静止态调用，流式高速吐字期间采用轻量分段渲染防抖动）
 */
export function renderRichMarkdown(raw: string): string {
  if (!raw) return '';

  // 先提取代码块保护，避免代码块里的 $ 被误当成公式
  const codePlaceholders: string[] = [];
  let text = raw.replace(/```[\s\S]*?```|`[^`\n]+`/g, (match) => {
    const idx = codePlaceholders.length;
    codePlaceholders.push(match);
    return `@@AURA_CODE_${idx}@@`;
  });

  // 处理块级公式 $$...$$ 与 \[...\]
  const mathPlaceholders: string[] = [];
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

  // 还原代码块后交由 marked 解析
  text = text.replace(/@@AURA_CODE_(\d+)@@/g, (_, idx) => codePlaceholders[Number(idx)] ?? '');

  let parsed = marked.parse(text, { async: false }) as string;

  // 还原已安全渲染的 KaTeX HTML
  parsed = parsed.replace(/@@AURA_MATH_(\d+)@@/g, (_, idx) => mathPlaceholders[Number(idx)] ?? '');

  return DOMPurify.sanitize(parsed, {
    ADD_ATTR: ['data-copy-code', 'target', 'rel', 'style', 'aria-hidden'],
    ADD_TAGS: ['math', 'semantics', 'mrow', 'mi', 'mo', 'mn', 'msup', 'msub', 'mfrac', 'annotation']
  });
}
