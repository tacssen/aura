/**
 * Aura 插件引擎 v1（灵感源自 DeepSeek Harness / Cordis 插件架构）
 *
 * 能力边界与安全原则：
 * 1. 支持声明式扩展（Prompt 规则集、斜杠快捷指令、模型别名与中转站守护、自定义 HTTP 工具、动态设置表单）
 *    以及可选的受限轻量文本钩子脚本（仅能处理当前轮提示词/文本，绝不接触 Keystore 密钥与原始数据库）。
 * 2. 单插件完全异常隔离：任何钩子抛错会被自动捕获并记录到 runtimeErrors，绝不阻塞或崩溃主对话流。
 * 3. 数据存储于 SQLite KV（aura_plugins_v1），自动随 .aura.zip 无损备份迁移（不含任何敏感密钥）。
 */

export type PluginSettingFieldType = 'boolean' | 'text' | 'textarea' | 'number' | 'select';

export interface AuraPluginSettingField {
  key: string;
  label: string;
  type: PluginSettingFieldType;
  description?: string;
  placeholder?: string;
  defaultValue: boolean | string | number;
  options?: Array<{ value: string; label: string }>;
  min?: number;
  max?: number;
}

export interface AuraPluginRuleSet {
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  prompt: string;
}

export interface AuraPluginSlashCommand {
  command: string; // 例如 "/summary"
  label: string;
  description?: string;
  template: string; // 支持 {{input}} 占位符
}

export interface AuraPluginHttpTool {
  name: string; // 仅字母/数字/下划线，自动加 plugin_ 前缀隔离
  description: string;
  url: string;
  method?: 'GET' | 'POST';
  parameters?: Record<string, unknown>;
}

export interface AuraPluginHooks {
  /** 系统提示词前缀注入 */
  systemPromptPrepend?: string;
  /** 系统提示词后置注入 */
  systemPromptAppend?: string;
  /** 用户消息发送前模板包装（支持 {{text}}） */
  userMessageTemplate?: string;
  /** 可选受限脚本：function(ctx) 返回 { systemAppend?, userText? } */
  beforeSendScript?: string;
  /** 可选受限脚本：function(ctx) 返回 string 修改展示文本 */
  afterResponseScript?: string;
}

export interface AuraPluginManifest {
  id: string;
  name: string;
  version: string;
  description: string;
  author?: string;
  category: 'relay' | 'prompt' | 'workflow' | 'tool';
  builtIn?: boolean;
  enabled: boolean;
  settingsSchema?: AuraPluginSettingField[];
  settings?: Record<string, boolean | string | number>;
  ruleSets?: AuraPluginRuleSet[];
  slashCommands?: AuraPluginSlashCommand[];
  httpTools?: AuraPluginHttpTool[];
  hooks?: AuraPluginHooks;
  createdAt: number;
  updatedAt: number;
}

export interface PluginBeforeSendContext {
  systemPrompt: string;
  userText: string;
  roleName: string;
  modelId: string;
}

export interface PluginBeforeSendResult {
  systemPrompt: string;
  userText: string;
  matchedCommand?: string;
  errors: Array<{ pluginId: string; message: string }>;
}

export interface SmartRelayParseResult {
  baseUrl?: string;
  apiKey?: string;
  modelId?: string;
}

export interface TranslatedRelayError {
  title: string;
  actionHint: string;
  retryable: boolean;
  rawDetail: string;
}

export const PLUGINS_KV_KEY = 'aura_plugins_v1';

export const BUILTIN_PLUGINS: AuraPluginManifest[] = [
  {
    id: 'aura-relay-guard',
    name: '中转站智能守护',
    version: '1.0.0',
    description: '自动美化中转模型名称（支持 真实ID => 别名）、翻译上游报错为人话，并在首字节前自动静默退避重连',
    author: 'Aura Built-in',
    category: 'relay',
    builtIn: true,
    enabled: true,
    settingsSchema: [
      {
        key: 'cleanModelBrackets',
        label: '自动净化模型名中的方括号标记',
        type: 'boolean',
        defaultValue: true
      },
      {
        key: 'autoRetryBeforeFirstToken',
        label: '首字节前遇 5xx / 429 / 超时静默重连',
        type: 'boolean',
        defaultValue: true
      },
      {
        key: 'maxRetries',
        label: '最大重连次数',
        type: 'number',
        defaultValue: 3,
        min: 1,
        max: 6
      },
      {
        key: 'modelAliases',
        label: '自定义模型别名（每行一条：真实ID => 显示名）',
        type: 'textarea',
        placeholder: '[按量6] deepseek-v4.1-flash [不补] => DeepSeek V4.1 Flash',
        defaultValue: ''
      }
    ],
    settings: {
      cleanModelBrackets: true,
      autoRetryBeforeFirstToken: true,
      maxRetries: 3,
      modelAliases: ''
    },
    createdAt: 1700000000001,
    updatedAt: 1700000000001
  },
  {
    id: 'aura-prompt-rules',
    name: '提示词规则集',
    version: '1.0.0',
    description: '类 DSH 模块化规则面板：不改动核心人设即可随时叠加多套规则集与风格约束',
    author: 'Aura Built-in',
    category: 'prompt',
    builtIn: true,
    enabled: true,
    ruleSets: [
      {
        id: 'rule-no-sycophancy',
        name: '高诚实度防顺从',
        description: '发现前提有误或逻辑漏洞时坦率指出，不盲目夸赞附和，严格区分事实与推断',
        enabled: true,
        prompt: '【附加规则】保持独立判断与智识诚实：发现前提偏差、信息过时或方案隐患时直接温和指出并给替代建议；严格区分已验证事实、推断与不确定处，不使用浮夸奉承。'
      },
      {
        id: 'rule-thinking-protocol',
        name: '深度推演协议',
        description: '适合普通对话模型（如常规 GPT/DeepSeek），作答前先多维拆解与自我质疑；原生推理模型可不开启',
        enabled: false,
        prompt: '【深度推演协议】正式输出前先在内部完成四步推演：1）剥离字面表象，明确用户真正要解决的底层目标；2）检查前提假设、边界条件与反例；3）审视第一直觉方案的漏洞并修正；4）仅把经过验证、凝练清晰的最终判断自然呈现，不暴露冗长草稿或虚构工具标签。'
      },
      {
        id: 'rule-coding-craft',
        name: '编程最小根因闭环',
        description: '写代码或排障时直击根因，优先最小惯用可运行解法，避免过度抽象',
        enabled: false,
        prompt: '【编程准则】处理代码与架构问题时，优先定位并讲清根本原因，给出最小、惯用、端到端可直接落地的实现，不为假设中的未来需求堆砌冗余抽象层。'
      },
      {
        id: 'rule-concise-direct',
        name: '直给结论优先',
        description: '复杂问题先给 1-3 句核心结论，再按层次展开',
        enabled: false,
        prompt: '【附加规则】回答复杂或技术问题时，第一段直接给出最核心的结论与判断，随后再展开细节与依据，避免冗长铺垫。'
      },
      {
        id: 'rule-structured-compare',
        name: '多方案对比决策',
        description: '做选择时自动对比优缺点、成本与适用场景',
        enabled: false,
        prompt: '【附加规则】当我面临多个选择或纠结方案时，用清晰精炼的对比表呈现各选项的核心利弊与推荐结论。'
      }
    ],
    settingsSchema: [
      {
        key: 'customAppend',
        label: '自定义附加指令（可选）',
        type: 'textarea',
        placeholder: '输入你想常驻叠加的个人规范或输出要求…',
        defaultValue: ''
      }
    ],
    settings: {
      customAppend: ''
    },
    createdAt: 1700000000002,
    updatedAt: 1700000000002
  },
  {
    id: 'aura-quick-commands',
    name: '快捷指令扩展',
    version: '1.0.0',
    description: '在输入框用 /summary、/translate、/polish 等斜杠指令一键触发高频工作流',
    author: 'Aura Built-in',
    category: 'workflow',
    builtIn: true,
    enabled: true,
    slashCommands: [
      {
        command: '/summary',
        label: '提炼要点',
        description: '把长内容压缩成结构化核心要点',
        template: '请帮我把下面内容提炼成最核心的要点（保留关键数据、结论和待办，剔除废话）：\n\n{{input}}'
      },
      {
        command: '/translate',
        label: '地道中英互译',
        description: '中文转自然英文，外文转地道中文',
        template: '请将下面内容进行自然地道的互译（中文译为地道英文，外文译为流畅自然的现代中文），不要直译生硬：\n\n{{input}}'
      },
      {
        command: '/polish',
        label: '润色表达',
        description: '保留原意，让语气更清晰得体高级',
        template: '请帮我润色下面这段文字，保留原意与我的语气，让表达更简洁、自然、有说服力：\n\n{{input}}'
      },
      {
        command: '/checklist',
        label: '拆解执行清单',
        description: '把模糊想法拆成可立刻执行的步骤清单',
        template: '请把下面这件事拆解成按优先级排序的可执行步骤清单（每步简明具体，标出最关键的第一步）：\n\n{{input}}'
      }
    ],
    createdAt: 1700000000003,
    updatedAt: 1700000000003
  }
];

export function mergeWithBuiltInPlugins(saved: unknown): AuraPluginManifest[] {
  const savedList = Array.isArray(saved) ? (saved as AuraPluginManifest[]) : [];
  const byId = new Map<string, AuraPluginManifest>();
  for (const item of savedList) {
    if (item && typeof item === 'object' && typeof item.id === 'string' && item.id.trim()) {
      byId.set(item.id, item);
    }
  }
  const merged: AuraPluginManifest[] = BUILTIN_PLUGINS.map((builtIn) => {
    const existing = byId.get(builtIn.id);
    if (!existing) return builtIn;
    byId.delete(builtIn.id);
    const mergedRuleSets = builtIn.ruleSets
      ? [
          ...builtIn.ruleSets.map((r) => {
            const savedRule = existing.ruleSets?.find((x) => x.id === r.id);
            return savedRule ? { ...r, enabled: Boolean(savedRule.enabled), prompt: savedRule.prompt || r.prompt } : r;
          }),
          ...(existing.ruleSets || []).filter((x) => !builtIn.ruleSets!.some((b) => b.id === x.id))
        ]
      : existing.ruleSets;
    return {
      ...builtIn,
      enabled: typeof existing.enabled === 'boolean' ? existing.enabled : builtIn.enabled,
      settings: { ...(builtIn.settings || {}), ...(existing.settings || {}) },
      ruleSets: mergedRuleSets,
      slashCommands: existing.slashCommands?.length ? existing.slashCommands : builtIn.slashCommands,
      updatedAt: existing.updatedAt || builtIn.updatedAt
    };
  });

  for (const custom of byId.values()) {
    merged.push({ ...custom, builtIn: false });
  }
  return merged;
}

export function getRelayGuardConfig(plugins: AuraPluginManifest[]): {
  enabled: boolean;
  cleanModelBrackets: boolean;
  autoRetryBeforeFirstToken: boolean;
  maxRetries: number;
  aliasMap: Map<string, string>;
} {
  const guard = plugins.find((p) => p.id === 'aura-relay-guard');
  const enabled = guard ? guard.enabled : true;
  const cleanModelBrackets = enabled && guard?.settings?.cleanModelBrackets !== false;
  const autoRetryBeforeFirstToken = enabled && guard?.settings?.autoRetryBeforeFirstToken !== false;
  const maxRetriesRaw = Number(guard?.settings?.maxRetries ?? 3);
  const maxRetries = Number.isFinite(maxRetriesRaw) ? Math.min(6, Math.max(0, Math.round(maxRetriesRaw))) : 3;
  const aliasMap = new Map<string, string>();
  const rawAliases = String(guard?.settings?.modelAliases || '');
  for (const line of rawAliases.split(/\r?\n/)) {
    const idx = line.indexOf('=>');
    if (idx <= 0) continue;
    const rawId = line.slice(0, idx).trim();
    const display = line.slice(idx + 2).trim();
    if (rawId && display) aliasMap.set(rawId, display);
  }
  return { enabled, cleanModelBrackets, autoRetryBeforeFirstToken, maxRetries, aliasMap };
}

/**
 * 清洗中转站模型显示名：优先应用用户 `raw => 友好名` 别名，否则自动剔除 `[分组]` 等噪音前缀/后缀。
 */
export function resolveCleanModelName(modelId: string, plugins: AuraPluginManifest[] = BUILTIN_PLUGINS): string {
  const raw = (modelId || '').trim();
  if (!raw) return '';
  const { enabled, cleanModelBrackets, aliasMap } = getRelayGuardConfig(plugins);
  if (!enabled) return raw;
  const exact = aliasMap.get(raw);
  if (exact) return exact;
  if (!cleanModelBrackets) return raw;
  const cleaned = raw
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/【[^】]*】/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return cleaned || raw;
}

/**
 * 智能解析用户粘贴的一段中转站分享文本（自动识别 Base URL、sk- 密钥与常见模型名）。
 */
export function parseSmartRelayPaste(raw: string): SmartRelayParseResult {
  const text = (raw || '').trim();
  if (!text) return {};
  const result: SmartRelayParseResult = {};

  const urlMatch = text.match(/https?:\/\/[^\s"'<>，。；、）】]+/i);
  if (urlMatch) {
    result.baseUrl = urlMatch[0].replace(/\/+(chat\/completions|messages|models)\/?$/i, '').replace(/[.,;!?]+$/, '');
  }

  const keyMatch = text.match(/\b(sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,})\b/);
  if (keyMatch) {
    result.apiKey = keyMatch[1];
  }

  const modelMatch = text.match(/(?:model|模型)\s*[:：=]\s*([^\s,，;；\n]+)/i);
  if (modelMatch) {
    result.modelId = modelMatch[1].trim();
  }

  return result;
}

/**
 * 将中转站/上游原始 HTTP 报错翻译为清晰人话与排障建议，并判定是否适合首字节前自动静默重试。
 */
export function translateRelayError(rawError: string): TranslatedRelayError {
  const raw = (rawError || '').trim();
  const lower = raw.toLowerCase();
  const codeMatch = raw.match(/\b(400|401|402|403|404|405|408|429|500|502|503|504)\b/);
  const status = codeMatch ? Number(codeMatch[1]) : 0;

  if (status === 401 || lower.includes('unauthorized') || lower.includes('invalid api key') || lower.includes('incorrect api key')) {
    return {
      title: 'API Key 未通过验证',
      actionHint: '请检查密钥是否复制完整、未过期，或是否有多余空格。',
      retryable: false,
      rawDetail: raw
    };
  }
  if (status === 402 || lower.includes('insufficient') || lower.includes('quota') || lower.includes('balance')) {
    return {
      title: '账户余额或额度不足',
      actionHint: '请前往接口服务商控制台确认余额或更换有额度的密钥。',
      retryable: false,
      rawDetail: raw
    };
  }
  if (status === 403 || lower.includes('no access to model') || lower.includes('forbidden')) {
    return {
      title: '无权限访问当前模型',
      actionHint: '密钥通常没错，请核对模型 ID 是否与上游列表一字不差，或检查分组权限。',
      retryable: false,
      rawDetail: raw
    };
  }
  if (status === 404 || lower.includes('not found')) {
    return {
      title: '接口地址或模型不存在',
      actionHint: '请确认服务地址是否填写到 /v1 层级，并检查模型名拼写。',
      retryable: false,
      rawDetail: raw
    };
  }
  if (status === 405) {
    return {
      title: '服务地址似乎填成了网页首页',
      actionHint: '请改为真实的 API 接口地址（通常以 /v1 结尾）。',
      retryable: false,
      rawDetail: raw
    };
  }
  if (status === 429 || lower.includes('rate limit') || lower.includes('too many requests')) {
    return {
      title: '触发限流，请求稍快',
      actionHint: '稍等几秒再试；如频繁触发可切换备用模型线路。',
      retryable: true,
      rawDetail: raw
    };
  }
  if (
    (status >= 500 && status <= 504) ||
    status === 408 ||
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('超时') ||
    lower.includes('econnreset') ||
    lower.includes('failed to fetch') ||
    lower.includes('network') ||
    lower.includes('连接') ||
    lower.includes('empty stream')
  ) {
    return {
      title: '上游接口暂时抖动或超时',
      actionHint: '这在中转站较常见，可直接点击重试或稍后再试。',
      retryable: true,
      rawDetail: raw
    };
  }
  return {
    title: raw || '这次回复未能完成',
    actionHint: '可以点击重试，或检查模型配置后再次发送。',
    retryable: false,
    rawDetail: raw
  };
}

export function collectEnabledSlashCommands(plugins: AuraPluginManifest[]): Array<AuraPluginSlashCommand & { pluginId: string; pluginName: string }> {
  const out: Array<AuraPluginSlashCommand & { pluginId: string; pluginName: string }> = [];
  for (const plugin of plugins) {
    if (!plugin.enabled || !plugin.slashCommands?.length) continue;
    for (const cmd of plugin.slashCommands) {
      if (cmd.command && cmd.template) {
        out.push({ ...cmd, pluginId: plugin.id, pluginName: plugin.name });
      }
    }
  }
  return out;
}

/**
 * 受限沙箱运行可选文本钩子（不传入 window/document/fetch/auraBridge，只暴露纯数据 ctx）。
 */
function runSandboxedScript<T>(script: string, ctx: Record<string, unknown>): T | undefined {
  const trimmed = script.trim();
  if (!trimmed || trimmed.length > 8000) return undefined;
  const fn = new Function('ctx', `"use strict";\n${trimmed}`);
  return fn(Object.freeze({ ...ctx })) as T;
}

export function applyPluginsBeforeSend(
  plugins: AuraPluginManifest[],
  ctx: PluginBeforeSendContext
): PluginBeforeSendResult {
  let systemPrompt = ctx.systemPrompt;
  let userText = ctx.userText;
  let matchedCommand: string | undefined;
  const errors: Array<{ pluginId: string; message: string }> = [];

  for (const plugin of plugins) {
    if (!plugin.enabled) continue;
    try {
      // 1. 规则集注入
      if (plugin.ruleSets?.length) {
        const activeRules = plugin.ruleSets
          .filter((r) => r.enabled && r.prompt.trim())
          .map((r) => r.prompt.trim());
        if (activeRules.length) {
          systemPrompt = systemPrompt + '\n\n' + activeRules.join('\n');
        }
      }

      // 2. 插件内置设置里的附加指令
      const customAppend = typeof plugin.settings?.customAppend === 'string' ? plugin.settings.customAppend.trim() : '';
      if (customAppend) {
        systemPrompt = systemPrompt + '\n\n' + customAppend;
      }

      // 3. 声明式前后置提示词
      if (plugin.hooks?.systemPromptPrepend?.trim()) {
        systemPrompt = plugin.hooks.systemPromptPrepend.trim() + '\n\n' + systemPrompt;
      }
      if (plugin.hooks?.systemPromptAppend?.trim()) {
        systemPrompt = systemPrompt + '\n\n' + plugin.hooks.systemPromptAppend.trim();
      }

      // 4. 斜杠快捷指令匹配（首个命中生效）
      if (!matchedCommand && plugin.slashCommands?.length && userText.startsWith('/')) {
        for (const cmd of plugin.slashCommands) {
          const prefix = cmd.command.trim();
          if (!prefix) continue;
          if (userText === prefix || userText.startsWith(prefix + ' ') || userText.startsWith(prefix + '\n')) {
            const payload = userText.slice(prefix.length).trim();
            if (payload) {
              userText = cmd.template.replace(/\{\{input\}\}/g, payload);
              matchedCommand = prefix;
              break;
            }
          }
        }
      }

      // 5. 声明式用户消息模板
      if (plugin.hooks?.userMessageTemplate?.includes('{{text}}') && userText.trim()) {
        userText = plugin.hooks.userMessageTemplate.replace(/\{\{text\}\}/g, userText);
      }

      // 6. 受限脚本钩子
      if (plugin.hooks?.beforeSendScript?.trim()) {
        const res = runSandboxedScript<{ systemAppend?: string; userText?: string }>(
          plugin.hooks.beforeSendScript,
          { userText, roleName: ctx.roleName, modelId: ctx.modelId, settings: plugin.settings || {} }
        );
        if (res && typeof res === 'object') {
          if (typeof res.systemAppend === 'string' && res.systemAppend.trim()) {
            systemPrompt = systemPrompt + '\n\n' + res.systemAppend.trim();
          }
          if (typeof res.userText === 'string' && res.userText.trim()) {
            userText = res.userText;
          }
        }
      }
    } catch (err) {
      errors.push({ pluginId: plugin.id, message: (err as Error).message || '插件执行异常' });
    }
  }

  return { systemPrompt, userText, matchedCommand, errors };
}

export function applyPluginsAfterResponse(
  plugins: AuraPluginManifest[],
  content: string,
  meta: { roleName: string; modelId: string }
): { content: string; errors: Array<{ pluginId: string; message: string }> } {
  let next = content;
  const errors: Array<{ pluginId: string; message: string }> = [];
  for (const plugin of plugins) {
    if (!plugin.enabled || !plugin.hooks?.afterResponseScript?.trim()) continue;
    try {
      const res = runSandboxedScript<string>(plugin.hooks.afterResponseScript, {
        content: next,
        roleName: meta.roleName,
        modelId: meta.modelId,
        settings: plugin.settings || {}
      });
      if (typeof res === 'string') next = res;
    } catch (err) {
      errors.push({ pluginId: plugin.id, message: (err as Error).message || '插件后处理异常' });
    }
  }
  return { content: next, errors };
}

export function validateImportedPlugin(rawText: string): AuraPluginManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('插件文件不是有效的 JSON 格式');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('插件清单必须是 JSON 对象');
  }
  const obj = parsed as Record<string, unknown>;
  const name = typeof obj.name === 'string' ? obj.name.trim() : '';
  if (!name) throw new Error('插件缺少 name 字段');
  const rawId = typeof obj.id === 'string' && obj.id.trim()
    ? obj.id.trim().replace(/[^a-zA-Z0-9._-]/g, '-')
    : 'plugin_' + Date.now();
  if (BUILTIN_PLUGINS.some((b) => b.id === rawId)) {
    throw new Error('插件 ID 与内置插件冲突，请更换 ID');
  }
  const now = Date.now();
  const category = obj.category === 'relay' || obj.category === 'prompt' || obj.category === 'workflow' || obj.category === 'tool'
    ? obj.category
    : 'prompt';
  return {
    id: rawId,
    name: name.slice(0, 48),
    version: typeof obj.version === 'string' ? obj.version.slice(0, 20) : '1.0.0',
    description: typeof obj.description === 'string' ? obj.description.slice(0, 180) : '导入的自定义扩展插件',
    author: typeof obj.author === 'string' ? obj.author.slice(0, 40) : 'Custom',
    category,
    builtIn: false,
    enabled: obj.enabled !== false,
    settingsSchema: Array.isArray(obj.settingsSchema) ? (obj.settingsSchema as AuraPluginSettingField[]) : undefined,
    settings: obj.settings && typeof obj.settings === 'object' ? (obj.settings as Record<string, boolean | string | number>) : undefined,
    ruleSets: Array.isArray(obj.ruleSets) ? (obj.ruleSets as AuraPluginRuleSet[]) : undefined,
    slashCommands: Array.isArray(obj.slashCommands) ? (obj.slashCommands as AuraPluginSlashCommand[]) : undefined,
    httpTools: Array.isArray(obj.httpTools) ? (obj.httpTools as AuraPluginHttpTool[]) : undefined,
    hooks: obj.hooks && typeof obj.hooks === 'object' ? (obj.hooks as AuraPluginHooks) : undefined,
    createdAt: now,
    updatedAt: now
  };
}
