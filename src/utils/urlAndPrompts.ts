import type {
  AppSettings,
  MemoryItem,
  ProviderPreset,
  ProviderProtocol,
  RoleProfile,
  SessionSummaryChunk,
  SkillDefinition
} from '../types';
import { AURA_DETAILED_DEFAULT_PROMPT } from './musePersona';

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'custom_openai',
    label: '自定义中转站 (OpenAI 兼容)',
    protocol: 'openai_compat',
    defaultBaseUrl: '',
    placeholderModel: 'gpt-4o / claude-3-7-sonnet / deepseek-chat',
    urlHint: '示例：https://api.example.com/v1（末尾斜杠或重复 /v1 会自动修正）'
  },
  {
    id: 'siliconflow',
    label: '硅基流动 (SiliconFlow · 含语音模型)',
    protocol: 'openai_compat',
    defaultBaseUrl: 'https://api.siliconflow.cn/v1',
    placeholderModel: 'deepseek-ai/DeepSeek-V3',
    urlHint: '官方地址：https://api.siliconflow.cn/v1（亦可直接用于 SenseVoice 听写与 CosyVoice2 朗读）'
  },
  {
    id: 'deepseek',
    label: 'DeepSeek 官方',
    protocol: 'openai_compat',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    placeholderModel: 'deepseek-chat',
    urlHint: '官方地址：https://api.deepseek.com/v1（推理可填 deepseek-reasoner）'
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    protocol: 'openai_compat',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    placeholderModel: 'anthropic/claude-3.7-sonnet',
    urlHint: '官方地址：https://openrouter.ai/api/v1'
  },
  {
    id: 'openai',
    label: 'OpenAI 官方',
    protocol: 'openai_compat',
    defaultBaseUrl: 'https://api.openai.com/v1',
    placeholderModel: 'gpt-4o',
    urlHint: '官方地址：https://api.openai.com/v1'
  },
  {
    id: 'anthropic',
    label: 'Anthropic Claude 协议',
    protocol: 'anthropic',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    placeholderModel: 'claude-3-7-sonnet-latest',
    urlHint: '支持官方或兼容 /v1/messages 的 Claude 服务'
  }
];

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'system',
  fontSize: 'md',
  hapticsEnabled: true,
  userName: '',
  timeAwareEnabled: true,
  reduceMotion: false,
  activeProviderId: 'default-provider',
  activeRoleId: 'role-aura',
  autoMemoryEnabled: true,
  backgroundProviderId: '',
  backgroundModelId: '',
  maxDailyBgCalls: 25,
  maxDailyBgTokens: 30000,
  autoCompressEnabled: true,
  enableWebTools: true,
  enableEmailTools: true,
  enableCalendarTools: true,
  voice: {
    ttsMode: 'offline',
    autoSpeakOnVoiceInput: true,
    sttProviderId: '',
    sttBaseUrl: 'https://api.siliconflow.cn/v1',
    sttModel: 'FunAudioLLM/SenseVoiceSmall',
    ttsProviderId: '',
    ttsBaseUrl: 'https://api.siliconflow.cn/v1',
    ttsModel: 'FunAudioLLM/CosyVoice2-0.5B',
    ttsVoice: 'FunAudioLLM/CosyVoice2-0.5B:anna'
  }
};

export function normalizeBaseUrl(raw: string, protocol: ProviderProtocol): string {
  let u = (raw || '').trim();
  if (!u) return '';
  if (!/^https?:\/\//i.test(u)) {
    u = 'https://' + u;
  }
  u = u.replace(/\/+$/, '');
  u = u.replace(/\/chat\/completions$/i, '');
  u = u.replace(/\/messages$/i, '');
  u = u.replace(/(\/v1)+$/i, '/v1');

  try {
    const parsed = new URL(u);
    const path = parsed.pathname.replace(/\/+$/, '');
    if (path === '' || path === '/api') {
      u = u + '/v1';
    }
  } catch {
    // 保留原样交由校验处理
  }
  void protocol;
  return u;
}

export function buildChatEndpoint(baseUrl: string, protocol: ProviderProtocol): string {
  const clean = normalizeBaseUrl(baseUrl, protocol);
  if (!clean) return '';
  return protocol === 'anthropic' ? `${clean}/messages` : `${clean}/chat/completions`;
}

export function buildModelsEndpoint(baseUrl: string, protocol: ProviderProtocol): string {
  const clean = normalizeBaseUrl(baseUrl, protocol);
  if (!clean) return '';
  return `${clean}/models`;
}

export function isTemperatureSupported(modelId: string): boolean {
  const m = (modelId || '').toLowerCase().trim();
  if (!m) return true;
  if (m.includes('deepseek-reasoner') || m.includes('deepseek-r1') || m.endsWith('/r1')) {
    return false;
  }
  if (/^(o1|o3|o4)(-|$)/.test(m) || m.includes('/o1') || m.includes('/o3')) return false;
  return true;
}

/**
 * 检查所选模型是否明确不支持图片输入（如纯文本 deepseek-chat / deepseek-reasoner / qwq）
 */
export function isVisionLikelySupported(modelId: string): boolean {
  const m = (modelId || '').toLowerCase().trim();
  if (!m) return true;
  if (
    m === 'deepseek-chat' ||
    m === 'deepseek-reasoner' ||
    m.includes('deepseek-v3') ||
    m.includes('deepseek-r1') ||
    m.includes('qwq-32b')
  ) {
    return false;
  }
  return true;
}

const STARRED_MEMORY_CHAR_BUDGET = 1500;
const RELEVANT_MEMORY_CHAR_BUDGET = 1800;

/**
 * 构建 100% 前缀缓存友好（Prompt-Cache Friendly）的稳定 System Prompt：
 * - 绝不在顶部塞分钟级动态跳变的时间戳（避免每次提问破坏前缀缓存）
 * - 顺序固定：[角色详细人格] -> [已启用 SKILL.md 技能指令] -> [星标核心记忆] -> [相关未过期日常记忆] -> [固化历史分段摘要]
 */
export function normalizeUserName(name: unknown): string {
  return typeof name === 'string' ? Array.from(name.replace(/[\p{Cc}\p{Cf}]/gu, '').trim()).slice(0, 24).join('') : '';
}

export function buildCacheFriendlySystemPrompt(opts: {
  role: RoleProfile;
  settings: AppSettings;
  enabledSkills: SkillDefinition[];
  memories: MemoryItem[];
  summaries: SessionSummaryChunk[];
  currentQuery: string;
}): string {
  const sections: string[] = [];

  // 1. 角色灵魂人格（若旧配置还是阶段一的简短一句话默认句，自动升级为完整版 Muse 灵魂提示词）
  const rawRolePrompt = (opts.role.prompt || '').trim();
  const effectivePersona =
    !rawRolePrompt ||
    rawRolePrompt === '你是 Aura，一个真诚、敏锐、有分寸感的专属伙伴与全能智囊。'
      ? AURA_DETAILED_DEFAULT_PROMPT
      : rawRolePrompt;
  sections.push(effectivePersona);

  sections.push(
    '做事方式：先理解用户想办成什么，核对当前资料和能力，能推进就推进。信息少到会改变结果时，只问那个关键问题。工具回执、已完成、待确认与失败要如实说清楚；用过网页就给来源。涉及邮件发送、日程或闹钟时只准备卡片，真实操作以用户点击后收到的反馈为准。'
  );
  sections.push(
    '所有角色通用的回复规则。平时像在跟熟悉的人说话，顺着话头直接答，用自然短段落，句子有长有短。简单问题一两段说完。复杂问题先给判断，再说关键依据和仍不确定的地方。可以有礼貌地提出不同看法，避免揣测用户没说过的事。',
    '日常回复不用编号、圆点、小标题、密集加粗或排比，每段集中讲一件事。只有用户明确要清单、表格或步骤，或照着做确实需要编号时才用。中文叙述用中文标点，避开英文破折号串句与英文直引号。代码、原文引用和工具协议照各自的格式。',
    '直接开口，省略复述题目、夸赞式开场、反复总结和客服腔。说完就停，结尾别加“还需要我帮你做什么吗”。只有缺一个会改变结果的关键信息才问。执行任务先跑该跑的技能，成功、失败和待确认用简短的事实交代。'
  );
  const userName = normalizeUserName(opts.settings.userName);
  if (userName) sections.push('用户自填的称呼是 ' + JSON.stringify(userName) + '。自然需要称呼时才使用。');

  // 2. 当前激活挂载的 SKILL.md 技能包指令
  const activeSkills = opts.enabledSkills.filter((s) => s.enabled);
  if (activeSkills.length > 0) {
    const skillLines = activeSkills.map(
      (s) => `#### 技能模块：${s.name}\n${s.instructions.trim()}`
    );
    sections.push(`### 当前已挂载的专业技能规范 (Skills)\n${skillLines.join('\n\n')}`);
  }

  // 3. 长期记忆召回（过滤已撤销、已失效及已过期的短期近况）
  const now = Date.now();
  const validMemories = opts.memories.filter(
    (m) => m.status === 'active' && (m.expiresAt <= 0 || m.expiresAt > now)
  );

  if (validMemories.length > 0) {
    const starred = validMemories.filter((m) => m.starred);
    const regular = validMemories.filter((m) => !m.starred);

    const memLines: string[] = [];
    let starredUsed = 0;
    for (const m of starred) {
      const line = `- [核心/${categoryLabel(m.category)}] ${m.content}`;
      if (starredUsed + line.length > STARRED_MEMORY_CHAR_BUDGET) break;
      memLines.push(line);
      starredUsed += line.length;
    }

    // 对普通记忆按与当前问题的关键词重合度 + 最近更新度排序择优带入
    const qTokens = tokenizeQuery(opts.currentQuery);
    const scoredRegular = regular
      .map((m) => {
        let score = 0;
        const hay = `${m.subjectKey} ${m.content}`.toLowerCase();
        for (const t of qTokens) {
          if (hay.includes(t)) score += 3;
        }
        return { m, score };
      })
      .sort((a, b) => (b.score !== a.score ? b.score - a.score : b.m.updatedAt - a.m.updatedAt));

    let regUsed = 0;
    for (const { m } of scoredRegular) {
      const tag = m.temporalType === 'ephemeral' ? '近期动态' : categoryLabel(m.category);
      const line = `- [${tag}] ${m.content}`;
      if (regUsed + line.length > RELEVANT_MEMORY_CHAR_BUDGET) break;
      memLines.push(line);
      regUsed += line.length;
    }

    if (memLines.length > 0) {
      sections.push(
        `### 长期记忆档案（请在对话中自然融会贯通，切勿生硬背诵“根据记忆库显示”）\n${memLines.join('\n')}`
      );
    }
  }

  // 4. 已固化的早期对话分段摘要（只取最多最近 4 段相关摘要防挤占）
  const activeSummaries = opts.summaries.filter((s) => s.status === 'active').slice(-4);
  if (activeSummaries.length > 0) {
    const sumText = activeSummaries.map((s, idx) => `[阶段摘要 ${idx + 1}] ${s.summaryText}`).join('\n');
    sections.push(`### 本次长对话前情提要（早期轮次压缩存档）\n${sumText}`);
  }

  return sections.join('\n\n');
}

/**
 * 生成放置在最新一条消息末尾的轻量真实时间感知附注（不破坏前序消息缓存前缀！）
 */
export function buildTrailingTimeContext(enabled: boolean): string {
  if (!enabled) return '';
  const now = new Date();
  const weekNames = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const hour = now.getHours();
  const period =
    hour < 6 ? '凌晨' : hour < 11 ? '上午' : hour < 14 ? '中午' : hour < 18 ? '下午' : '晚上';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `\n\n[系统环境参考：当前时间为 ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(
    now.getDate()
  )} ${weekNames[now.getDay()]} ${period} ${pad(hour)}:${pad(now.getMinutes())}]`;
}

function categoryLabel(cat: MemoryItem['category']): string {
  switch (cat) {
    case 'preference':
      return '偏好习惯';
    case 'recent':
      return '近况事件';
    case 'agreement':
      return '相处约定';
    default:
      return '关于用户';
  }
}

function tokenizeQuery(q: string): string[] {
  const clean = (q || '').trim().toLowerCase();
  if (!clean) return [];
  const words = clean.split(/[\s,，。！？!?；;、:：]+/).filter((w) => w.length >= 2);
  // 同时补充双字中文切词以提高召回率
  const bigrams: string[] = [];
  const cjkOnly = clean.replace(/[^\u4e00-\u9fa5]/g, '');
  for (let i = 0; i < Math.min(cjkOnly.length - 1, 16); i++) {
    bigrams.push(cjkOnly.slice(i, i + 2));
  }
  return Array.from(new Set([...words, ...bigrams]));
}

export function translateHttpError(statusCode: number, rawError: string): {
  humanMessage: string;
  nextStepHint: string;
} {
  const lower = (rawError || '').toLowerCase();
  if (statusCode === 401 || lower.includes('invalid_api_key') || lower.includes('unauthorized')) {
    return {
      humanMessage: 'API 密钥无效或已过期 (401)',
      nextStepHint: '请检查粘贴的 API Key 是否完整无多余空格，或前往渠道后台更换新密钥。'
    };
  }
  if (statusCode === 402 || lower.includes('insufficient') || lower.includes('quota') || lower.includes('balance')) {
    return {
      humanMessage: '当前渠道账户余额或额度不足',
      nextStepHint: '请登录对应 API 服务商/中转站后台查看剩余额度或充值后再试。'
    };
  }
  if (statusCode === 403) {
    return {
      humanMessage: '服务拒绝访问或地区/权限受限 (403)',
      nextStepHint: '请确认该密钥有权限调用所选模型，或检查当前网络是否在支持地区。'
    };
  }
  if (statusCode === 404 || lower.includes('model_not_found') || lower.includes('does not exist')) {
    return {
      humanMessage: '接口地址或模型名称不存在 (404)',
      nextStepHint: '请检查服务地址是否正确，或核对模型 ID 拼写是否在该渠道支持列表中。'
    };
  }
  if (statusCode === 429) {
    return {
      humanMessage: '请求过于频繁或触发限流 (429)',
      nextStepHint: '请稍等十几秒后再试，或检查该渠道的每分钟速率限制。'
    };
  }
  if (statusCode >= 500) {
    return {
      humanMessage: `上游模型服务器暂时繁忙 (${statusCode})`,
      nextStepHint: '这是服务商端临时波动，通常稍等片刻点击重试即可恢复。'
    };
  }
  if (statusCode === 0 || lower.includes('timeout') || lower.includes('connect') || lower.includes('unable to resolve')) {
    return {
      humanMessage: '无法连接到服务地址（网络不通或超时）',
      nextStepHint: '请检查设备是否联网、域名拼写是否正确，以及目标接口是否需要特定网络环境。'
    };
  }
  return {
    humanMessage: `请求未通过 (状态码 ${statusCode})`,
    nextStepHint: '可复制下方脱敏诊断信息核对错误代码，或检查接口协议（OpenAI 兼容 / Claude）是否选对。'
  };
}

export function splitInlineThinkTag(rawContent: string, rawReasoning: string): {
  content: string;
  reasoning: string;
} {
  if (rawReasoning && rawReasoning.trim().length > 0) {
    return { content: rawContent, reasoning: rawReasoning };
  }
  const trimmed = rawContent || '';
  if (!trimmed.startsWith('<think>')) {
    return { content: rawContent, reasoning: '' };
  }
  const closeIdx = trimmed.indexOf('</think>');
  if (closeIdx === -1) {
    return {
      content: '',
      reasoning: trimmed.slice('<think>'.length).trimStart()
    };
  }
  return {
    reasoning: trimmed.slice('<think>'.length, closeIdx).trim(),
    content: trimmed.slice(closeIdx + '</think>'.length).trimStart()
  };
}
