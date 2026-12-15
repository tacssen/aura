/**
 * 轻量零依赖代码语法高亮器，专为移动端 WebView 低开销渲染设计。
 * 所有文本输出均先做 HTML 转义，再注入纯净的 <span class="tok-*"> 标记。
 */

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const KEYWORD_SETS: Record<string, Set<string>> = {
  js: new Set([
    'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger',
    'default', 'delete', 'do', 'else', 'enum', 'export', 'extends', 'false', 'finally',
    'for', 'from', 'function', 'get', 'if', 'implements', 'import', 'in', 'instanceof',
    'interface', 'let', 'new', 'null', 'of', 'package', 'private', 'protected', 'public',
    'readonly', 'return', 'set', 'static', 'super', 'switch', 'this', 'throw', 'true',
    'try', 'type', 'typeof', 'undefined', 'var', 'void', 'while', 'with', 'yield'
  ]),
  py: new Set([
    'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def', 'del',
    'elif', 'else', 'except', 'False', 'finally', 'for', 'from', 'global', 'if', 'import',
    'in', 'is', 'lambda', 'None', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return',
    'True', 'try', 'while', 'with', 'yield', 'match', 'case'
  ]),
  c_like: new Set([
    'abstract', 'auto', 'bool', 'break', 'case', 'catch', 'char', 'class', 'const', 'continue',
    'default', 'defer', 'do', 'double', 'else', 'enum', 'extern', 'false', 'final', 'finally',
    'float', 'fn', 'for', 'func', 'fun', 'go', 'goto', 'if', 'impl', 'implements', 'import',
    'in', 'int', 'interface', 'internal', 'let', 'long', 'loop', 'map', 'match', 'mod', 'mut',
    'namespace', 'new', 'nil', 'null', 'object', 'override', 'package', 'private', 'protected',
    'pub', 'public', 'range', 'ref', 'return', 'select', 'self', 'short', 'signed', 'sizeof',
    'static', 'struct', 'super', 'switch', 'template', 'this', 'throw', 'throws', 'trait',
    'true', 'try', 'type', 'typedef', 'typename', 'unsafe', 'unsigned', 'use', 'using', 'val',
    'var', 'virtual', 'void', 'volatile', 'when', 'where', 'while'
  ]),
  shell: new Set([
    'if', 'then', 'else', 'elif', 'fi', 'for', 'in', 'do', 'done', 'while', 'until', 'case',
    'esac', 'function', 'export', 'local', 'readonly', 'return', 'exit', 'true', 'false',
    'echo', 'cd', 'sudo', 'git', 'pnpm', 'npm', 'npx', 'node', 'python', 'python3', 'curl'
  ]),
  sql: new Set([
    'select', 'from', 'where', 'join', 'left', 'right', 'inner', 'outer', 'on', 'group', 'by',
    'order', 'asc', 'desc', 'limit', 'offset', 'insert', 'into', 'values', 'update', 'set',
    'delete', 'create', 'table', 'alter', 'drop', 'index', 'primary', 'key', 'not', 'null',
    'and', 'or', 'as', 'distinct', 'having', 'union', 'all', 'exists', 'case', 'when', 'then',
    'else', 'end', 'count', 'sum', 'avg', 'min', 'max', 'true', 'false'
  ])
};

function resolveFamily(langRaw: string): 'js' | 'py' | 'c_like' | 'json' | 'shell' | 'sql' | 'html' | 'css' | 'plain' {
  const lang = langRaw.trim().toLowerCase();
  if (!lang || lang === 'text' || lang === 'txt' || lang === 'plain') return 'plain';
  if (/^(js|jsx|ts|tsx|javascript|typescript|mjs|cjs)$/.test(lang)) return 'js';
  if (/^(py|python|python3)$/.test(lang)) return 'py';
  if (/^(json|jsonc|json5)$/.test(lang)) return 'json';
  if (/^(sh|bash|zsh|shell|powershell|ps1|bat|cmd)$/.test(lang)) return 'shell';
  if (/^(sql|sqlite|postgres|postgresql|mysql)$/.test(lang)) return 'sql';
  if (/^(html|xml|svg|vue)$/.test(lang)) return 'html';
  if (/^(css|scss|less)$/.test(lang)) return 'css';
  if (/^(java|kt|kotlin|c|cpp|cc|cxx|h|hpp|cs|csharp|go|golang|rs|rust|swift|dart|php)$/.test(lang)) return 'c_like';
  return 'plain';
}

function highlightJson(code: string): string {
  const tokenRe = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;
  let out = '';
  let last = 0;
  for (let m = tokenRe.exec(code); m; m = tokenRe.exec(code)) {
    out += escapeHtml(code.slice(last, m.index));
    const [full, str, colon, literal] = m;
    if (str) {
      out += colon
        ? `<span class="tok-prop">${escapeHtml(str)}</span>${escapeHtml(colon)}`
        : `<span class="tok-str">${escapeHtml(str)}</span>`;
    } else if (literal) {
      out += `<span class="tok-kw">${escapeHtml(literal)}</span>`;
    } else {
      out += `<span class="tok-num">${escapeHtml(full)}</span>`;
    }
    last = m.index + full.length;
  }
  return out + escapeHtml(code.slice(last));
}

function highlightHtml(code: string): string {
  const tokenRe = /(<!--[\s\S]*?-->)|(<\/?[A-Za-z][\w:-]*)|(\s+[A-Za-z_:][\w:.-]*)(=)("[^"]*"|'[^']*')|(\/?>)/g;
  let out = '';
  let last = 0;
  for (let m = tokenRe.exec(code); m; m = tokenRe.exec(code)) {
    out += escapeHtml(code.slice(last, m.index));
    if (m[1]) {
      out += `<span class="tok-comment">${escapeHtml(m[1])}</span>`;
    } else if (m[2]) {
      out += `<span class="tok-tag">${escapeHtml(m[2])}</span>`;
    } else if (m[3]) {
      out += `<span class="tok-prop">${escapeHtml(m[3])}</span>${escapeHtml(m[4])}<span class="tok-str">${escapeHtml(m[5])}</span>`;
    } else if (m[6]) {
      out += `<span class="tok-tag">${escapeHtml(m[6])}</span>`;
    }
    last = m.index + m[0].length;
  }
  return out + escapeHtml(code.slice(last));
}

function highlightCss(code: string): string {
  const tokenRe = /(\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(#[0-9a-fA-F]{3,8}\b|\b\d+(?:\.\d+)?(?:px|rem|em|%|vh|vw|dvh|ms|s|deg)?\b)|(@[a-zA-Z-]+)|([a-zA-Z-]+)(\s*:)/g;
  let out = '';
  let last = 0;
  for (let m = tokenRe.exec(code); m; m = tokenRe.exec(code)) {
    out += escapeHtml(code.slice(last, m.index));
    if (m[1]) out += `<span class="tok-comment">${escapeHtml(m[1])}</span>`;
    else if (m[2]) out += `<span class="tok-str">${escapeHtml(m[2])}</span>`;
    else if (m[3]) out += `<span class="tok-num">${escapeHtml(m[3])}</span>`;
    else if (m[4]) out += `<span class="tok-kw">${escapeHtml(m[4])}</span>`;
    else if (m[5]) out += `<span class="tok-prop">${escapeHtml(m[5])}</span>${escapeHtml(m[6])}`;
    last = m.index + m[0].length;
  }
  return out + escapeHtml(code.slice(last));
}

export function highlightCode(code: string, langRaw = ''): string {
  if (!code) return '';
  // 超长代码保护：超过 36,000 字符跳过正则着色以保持滚动流畅
  if (code.length > 36_000) return escapeHtml(code);

  const family = resolveFamily(langRaw);
  if (family === 'plain') return escapeHtml(code);
  if (family === 'json') return highlightJson(code);
  if (family === 'html') return highlightHtml(code);
  if (family === 'css') return highlightCss(code);

  const keywords = KEYWORD_SETS[family] || KEYWORD_SETS.js;
  const hashComment = family === 'py' || family === 'shell';
  const sqlComment = family === 'sql';

  const tokenRe = hashComment
    ? /(#[^\n]*)|("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|(@[A-Za-z_]\w*)|(\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)|(\b[A-Za-z_]\w*\b)(\s*\()?/g
    : sqlComment
    ? /(--[^\n]*|\/\*[\s\S]*?\*\/)|('(?:''|[^'])*'|"(?:\\.|[^"\\])*")|(\b\d+(?:\.\d+)?\b)|(\b[A-Za-z_]\w*\b)/g
    : /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|(`(?:\\.|[^`\\])*`|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|(@[A-Za-z_]\w*)|(\b0x[\da-fA-F]+\b|\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)|(\b[A-Za-z_$][\w$]*\b)(\s*\()?/g;

  let out = '';
  let last = 0;

  for (let m = tokenRe.exec(code); m; m = tokenRe.exec(code)) {
    out += escapeHtml(code.slice(last, m.index));
    const [full] = m;

    if (sqlComment) {
      const [, comment, str, num, word] = m;
      if (comment) out += `<span class="tok-comment">${escapeHtml(comment)}</span>`;
      else if (str) out += `<span class="tok-str">${escapeHtml(str)}</span>`;
      else if (num) out += `<span class="tok-num">${escapeHtml(num)}</span>`;
      else if (word) {
        out += keywords.has(word.toLowerCase())
          ? `<span class="tok-kw">${escapeHtml(word)}</span>`
          : escapeHtml(word);
      }
    } else {
      const [, comment, str, decorator, num, word, paren] = m;
      if (comment) out += `<span class="tok-comment">${escapeHtml(comment)}</span>`;
      else if (str) out += `<span class="tok-str">${escapeHtml(str)}</span>`;
      else if (decorator) out += `<span class="tok-meta">${escapeHtml(decorator)}</span>`;
      else if (num) out += `<span class="tok-num">${escapeHtml(num)}</span>`;
      else if (word) {
        if (keywords.has(word)) {
          out += `<span class="tok-kw">${escapeHtml(word)}</span>${paren ? escapeHtml(paren) : ''}`;
        } else if (paren) {
          out += `<span class="tok-fn">${escapeHtml(word)}</span>${escapeHtml(paren)}`;
        } else if (/^[A-Z][A-Za-z0-9_]*$/.test(word)) {
          out += `<span class="tok-type">${escapeHtml(word)}</span>`;
        } else {
          out += escapeHtml(word);
        }
      }
    }
    last = m.index + full.length;
  }

  return out + escapeHtml(code.slice(last));
}
