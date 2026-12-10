import type {
  AppSettings,
  ChatMessage,
  McpServerConfig,
  MemoryItem,
  ProviderConfig,
  SessionSummaryChunk,
  ToolExecutionStep,
  WebSearchMode
} from '../types';
import { auraBridge, type ApiWireMessage } from '../bridge/auraNative';
import { buildTrailingTimeContext } from './urlAndPrompts';
import { scanToolText } from './toolProtocol';

// ==================== 1. 极致省 Token 的上下文组装与块式延迟压缩 ====================

const ACTIVE_WINDOW_LOW = 14; // 压缩后保留最近 14 条原话
const ACTIVE_WINDOW_HIGH = 26; // 累积到 26 条才触发一次块压缩（连续 12 条内 100% 稳定前缀命中缓存！）
const RECENT_FULL_DOC_TURNS = 4; // 仅最近 4 条消息保留完整万字文档附件，更早轮次本地 0 Token 自动脱水

/**
 * 将历史对话转换为发送给模型的 Wire 消息列表：
 * - 跳过已被分段摘要覆盖的早期消息（绝不重复发送）
 * - 对较早轮次中的超大文档内容做本地零成本脱水折叠
 * - 仅在最后一条用户消息末尾追加轻量时间参考（不污染顶层 System Prompt 缓存）
 */
export function buildTokenSavingWireMessages(
  allMessages: ChatMessage[],
  summaries: SessionSummaryChunk[],
  timeAwareEnabled: boolean
): ApiWireMessage[] {
  const valid = allMessages.map((m) => m.role === 'assistant' ? { ...m, content: scanToolText(m.content).content } : m).filter(
    (m) =>
      m.status !== 'error' &&
      (m.content.trim().length > 0 || (m.attachments && m.attachments.length > 0))
  );

  // 找出已被分段摘要覆盖到的最新消息时间戳
  const maxSummarizedTime = summaries
    .filter((s) => s.status === 'active')
    .reduce((acc, s) => Math.max(acc, s.endMsgTime), 0);

  let unsummarized = valid.filter((m) => m.createdAt > maxSummarizedTime);
  // 兜底硬预算裁剪：即使关闭了自动摘要，单次最多携带最近 26 条
  if (unsummarized.length > ACTIVE_WINDOW_HIGH + 4) {
    unsummarized = unsummarized.slice(-ACTIVE_WINDOW_HIGH);
  }

  const total = unsummarized.length;
  return unsummarized.map((m, idx) => {
    const isRecent = idx >= total - RECENT_FULL_DOC_TURNS;
    const isVeryLastUser = idx === total - 1 && m.role === 'user';

    let textContent = m.content;
    const imageRelPaths: string[] = [];

    if (m.attachments && m.attachments.length > 0) {
      const docBlocks: string[] = [];
      for (const att of m.attachments) {
        if (att.kind === 'image' && att.mediaRelPath) {
          // 最近 6 条内的图片保留视觉传入，更早的附图转文字标记以节省昂贵的视觉 Token
          if (idx >= total - 6) {
            imageRelPaths.push(att.mediaRelPath);
          } else {
            docBlocks.push(`[前文已发送图片：${att.name}]`);
          }
        } else if (att.kind === 'document') {
          if (isRecent && att.extractedText) {
            docBlocks.push(
              `<attached_document name="${att.name}" meta="${att.metaLabel || ''}">\n${att.extractedText}\n</attached_document>`
            );
          } else {
            // 本地零 Token 自动脱水！无需调用模型即可砍掉数万字旧文档重复计费
            docBlocks.push(
              `[前文已上传并阅读文档《${att.name}》（${att.metaLabel || '本地文件'}，正文约 ${
                att.extractedText?.length || 0
              } 字，详见当轮对话结论）]`
            );
          }
        }
      }
      if (docBlocks.length > 0) {
        textContent = `${docBlocks.join('\n\n')}\n\n${textContent}`.trim();
      }
    }

    if (isVeryLastUser && timeAwareEnabled) {
      textContent += buildTrailingTimeContext(true);
    }

    return {
      role: m.role,
      content: textContent || '请查看附件内容',
      imageRelPaths: imageRelPaths.length > 0 ? imageRelPaths : undefined
    };
  });
}

/**
 * 检查是否需要执行一次块式增量摘要（每满 26 条才压缩最老的 12 条原始对话，绝不递归压缩旧摘要！）
 */
export async function maybeRunBlockSummaryCompaction(opts: {
  sessionId: string;
  roleId: string;
  allMessages: ChatMessage[];
  existingSummaries: SessionSummaryChunk[];
  settings: AppSettings;
  bgProvider: ProviderConfig;
}): Promise<SessionSummaryChunk | null> {
  if (!opts.settings.autoCompressEnabled) return null;

  const maxSummarizedTime = opts.existingSummaries
    .filter((s) => s.status === 'active')
    .reduce((acc, s) => Math.max(acc, s.endMsgTime), 0);

  const unsummarized = opts.allMessages.filter(
    (m) => m.status === 'done' && m.createdAt > maxSummarizedTime && m.content.trim().length > 0
  );

  if (unsummarized.length < ACTIVE_WINDOW_HIGH) {
    return null; // 未达到块阈值，保持零开销并锁死缓存前缀
  }

  const chunkToCompress = unsummarized.slice(0, unsummarized.length - ACTIVE_WINDOW_LOW);
  if (chunkToCompress.length < 6) return null;

  const dialogueLines = chunkToCompress
    .map((m) => `${m.role === 'user' ? '用户' : 'Aura'}: ${m.content.slice(0, 500)}`)
    .join('\n');

  const reserveTokens = Math.min(2800, Math.ceil(dialogueLines.length * 0.8) + 320);
  const taskId = `sum_${opts.sessionId}_${chunkToCompress[chunkToCompress.length - 1].createdAt}`;

  const res = await auraBridge.completeWithBudget({
    taskId,
    taskType: 'summary',
    roleId: opts.roleId,
    reserveTokens,
    maxDailyCalls: opts.settings.maxDailyBgCalls,
    maxDailyTokens: opts.settings.maxDailyBgTokens,
    providerId: opts.bgProvider.id,
    protocol: opts.bgProvider.protocol,
    baseUrl: opts.bgProvider.baseUrl,
    modelId: opts.bgProvider.modelId,
    systemPrompt:
      '你是高密度对话状态压缩器。请将以下对话片段浓缩为 160 字以内的客观事实提要。重点保留：(1) 用户的明确意图与已定决策；(2) 具体数字、日期、人名与项目名；(3) 尚未完成的承诺或下一步待办。彻底剔除寒暄客套。直接输出提要正文，不要加标题。',
    userPrompt: dialogueLines.slice(0, 6000)
  });

  if (!res.ok || !res.text?.trim()) return null;

  const newChunk: SessionSummaryChunk = {
    id: `sum_${Date.now()}`,
    sessionId: opts.sessionId,
    startMsgTime: chunkToCompress[0].createdAt,
    endMsgTime: chunkToCompress[chunkToCompress.length - 1].createdAt,
    summaryText: res.text.trim(),
    status: 'active',
    createdAt: Date.now()
  };

  await auraBridge.saveSessionSummary(newChunk);
  return newChunk;
}

// ==================== 2. 明确口令识别与后台合批长期记忆提议引擎 ====================

/**
 * 识别用户是否在话语中明确发出了“记住这件事”口令，若是则提取待核对内容供前端弹出确认保存卡
 */
export function detectExplicitRememberCommand(userText: string): string | null {
  const clean = userText.trim();
  if (clean.length < 4 || clean.length > 260) return null;
  const match = clean.match(/^(?:请你?|帮我|麻烦)?(?:记住|记一下|记下来|别忘了)[：:，,\s]*(.+)$/);
  if (match && match[1]?.trim()) {
    return match[1].trim();
  }
  return null;
}

function directMemoryProposal(message: ChatMessage): Record<string, unknown> | undefined {
  const quote = message.content.trim();
  const statement = quote.replace(/[。.！!]+$/, '');
  if (statement.length > 82 || /[：:“”"「」？?\n]|假如|如果|比如|好像|也许|可能|请问|帮我|记住|我们来|角色扮演/.test(statement)) return;
  const shortName = statement.match(/^我(?:叫|的名字是)\s*([\p{L}\p{N}·]{2,18})$/u);
  const residence = statement.match(/^我(?:现在|目前|一直|长期)?(?:常住|住在)\s*([\p{L}\p{N}·]{2,28})$/u);
  const preference = statement.match(/^我(?:平时|一直|通常|一向)?(很喜欢|喜欢|偏爱|不喜欢|不爱|习惯)\s*([^，,；;。]{2,45})$/);
  if (!shortName && !residence && !preference) return;
  const subject = shortName ? '称呼' : residence ? '常住地' :
    '偏好：' + preference![2].replace(/^(?:吃|喝|看|听|用|玩|穿)/, '').slice(0, 24);
  return {
    action: 'ADD', category: preference ? 'preference' : 'about_me', subjectKey: subject,
    content: statement, sourceQuote: quote, sourceMsgId: message.id, temporalType: 'permanent', expiresAt: 0
  };
}

/** Reuse the database's deduplication and version checks for clearly stated facts. */
export async function maybeExtractMemoriesInBackground(opts: {
  roleId: string;
  sessionId: string;
  allMessages: ChatMessage[];
  existingMemories: MemoryItem[];
  shouldApply?: () => boolean;
  settings: AppSettings;
  bgProvider: ProviderConfig;
}): Promise<{ applied: MemoryItem[]; pending: MemoryItem[] }> {
  if (!opts.settings.autoMemoryEnabled) {
    return { applied: [], pending: [] };
  }

  const lastProcessedTime = await auraBridge.getLastProcessedMsgTime(opts.sessionId);

  // 严格只取用户明确表达的有效句子（排除纯短寒暄如“你好/谢谢/继续”）
  const newUserMsgs = opts.allMessages.filter(
    (m) =>
      m.role === 'user' &&
      m.createdAt > lastProcessedTime &&
      m.content.trim().length >= 5 &&
      !detectExplicitRememberCommand(m.content) &&
      !/^(你好|嗨|在吗|谢谢|好的|继续|ok|hello|hi)[！!。.\s]*$/i.test(m.content.trim())
  );

  if (!newUserMsgs.length) {
    return { applied: [], pending: [] };
  }

  const batchSlice = newUserMsgs.slice(-6);
  const lastMsg = batchSlice[batchSlice.length - 1];
  const batchKey = `${opts.sessionId}:${lastMsg.id}`;

  // 本地检索同角色少量旧记忆摘要作为去重比对候选
  const direct = batchSlice.flatMap((message) => {
    const proposal = directMemoryProposal(message);
    return proposal ? [proposal] : [];
  });
  if (direct.length === batchSlice.length && (!opts.shouldApply || opts.shouldApply())) {
    return auraBridge.applyMemoryProposals({
      batchKey, roleId: opts.roleId, sessionId: opts.sessionId, upToMsgTime: lastMsg.createdAt, proposals: direct
    });
  }

  const candidateMemories = opts.existingMemories
    .filter((m) => m.status === 'active')
    .slice(0, 24)
    .map((m) => ({
      id: m.id,
      subjectKey: m.subjectKey,
      category: m.category,
      content: m.content,
      version: m.version
    }));

  const userLines = batchSlice
    .map((m) => `[msgId=${m.id}] 用户原话: ${m.content.slice(0, 400)}`)
    .join('\n');

  const sysPrompt = `你是严谨的长期记忆提议器。你只能从【用户原话】中提炼值得跨会话长期记住的个人事实、偏好习惯、重要人际/项目关系、近期安排或相处约定。
严禁记录：一次性知识问答、代码调试细节、客套寒暄、未经证实的假设。
时效区分：
- 长期稳定事实（如“常住上海”“不喝甜饮”“朋友老周是设计师”）设 temporalType="permanent", ttlDays=0；
- 短期会过期的近况（如“这周去杭州出差”“明天下午面试”）设 temporalType="ephemeral"，并给合理的 ttlDays（如 3~14 天），切勿把短期出差误判为搬家修改常住地！
去重规则：
- 对照下方【已有记忆候选】，若同一主题事实发生变化（如真正搬家换了常住城市），输出 action="UPDATE" 并填入对应 targetId 与 expectedVersion；
- 若无任何值得新增或更新的长期信息，直接输出 {"proposals": []}。

请严格只输出合法 JSON 对象，格式如下：
{
  "proposals": [
    {
      "action": "ADD" | "UPDATE",
      "targetId": "若是UPDATE填已有id，否则留空",
      "expectedVersion": 1,
      "category": "about_me" | "preference" | "recent" | "agreement",
      "subjectKey": "简短事实槽位名，如 常住城市 / 咖啡偏好 / 本周行程",
      "content": "第三人称精炼陈述，如 常住上海",
      "sourceQuote": "摘录对应的用户原句",
      "sourceMsgId": "对应的msgId",
      "temporalType": "permanent" | "ephemeral",
      "ttlDays": 0
    }
  ]
}`;

  const userPrompt = `【已有记忆候选】:\n${JSON.stringify(candidateMemories)}\n\n【本批新增用户原话】:\n${userLines}`;
  const reserveTokens = Math.min(2400, Math.ceil(userPrompt.length * 0.85) + 400);

  const resp = await auraBridge.completeWithBudget({
    taskId: `mem_${batchKey}`,
    taskType: 'memory',
    roleId: opts.roleId,
    reserveTokens,
    maxDailyCalls: opts.settings.maxDailyBgCalls,
    maxDailyTokens: opts.settings.maxDailyBgTokens,
    providerId: opts.bgProvider.id,
    protocol: opts.bgProvider.protocol,
    baseUrl: opts.bgProvider.baseUrl,
    modelId: opts.bgProvider.modelId,
    systemPrompt: sysPrompt,
    userPrompt
  }).catch(() => null);

  const keepDirect = () => direct.length && (!opts.shouldApply || opts.shouldApply())
    ? auraBridge.applyMemoryProposals({
        batchKey: 'direct:' + batchKey, roleId: opts.roleId, sessionId: opts.sessionId, upToMsgTime: 0, proposals: direct
      })
    : undefined;
  if (!resp?.ok || !resp.text) {
    const saved = keepDirect();
    if (saved) return saved;
    if (!resp || !('budgetBlocked' in resp) || !resp.budgetBlocked) throw new Error('记忆整理暂未完成');
    return { applied: [], pending: [] };
  }

  let parsedProposals: Array<Record<string, unknown>> = [];
  try {
    const jsonMatch = resp.text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) throw new Error('缺少记忆结果');
    {
      const obj = JSON.parse(jsonMatch[0]);
      if (!Array.isArray(obj?.proposals)) throw new Error('记忆结果无效');
      if (Array.isArray(obj?.proposals)) {
        const sources = new Map(batchSlice.map((m) => [m.id, m]));
        parsedProposals = obj.proposals.slice(0, 6).flatMap((p: Record<string, unknown>) => {
          const source = sources.get(String(p.sourceMsgId || ''));
          const quote = String(p.sourceQuote || '').trim();
          if (!source || !quote || !source.content.includes(quote) ||
              typeof p.content !== 'string' || !p.content.trim() || typeof p.subjectKey !== 'string') return [];
          const ttlDays = Number(p.ttlDays || 0);
          const expiresAt =
            p.temporalType === 'ephemeral' && ttlDays > 0
              ? Date.now() + ttlDays * 86400 * 1000
              : 0;
          return [{ ...p, sourceQuote: quote, expiresAt }];
        });
      }
    }
  } catch {
    const saved = keepDirect();
    if (saved) return saved;
    throw new Error('记忆整理暂未完成');
  }

  const proposedSources = new Set(parsedProposals.map((proposal) => proposal.sourceMsgId));
  parsedProposals.push(...direct.filter((proposal) => !proposedSources.has(proposal.sourceMsgId)));
  if (opts.shouldApply && !opts.shouldApply()) return { applied: [], pending: [] };

  return auraBridge.applyMemoryProposals({
    batchKey,
    roleId: opts.roleId,
    sessionId: opts.sessionId,
    upToMsgTime: lastMsg.createdAt,
    proposals: parsedProposals
  });
}

// ==================== 3. 智能体工具定义 (Skills / Connectors / MCP) 与执行 ====================

const todayQuery = /今天|今日|当天|today/i;
const newsQuery = /新闻|热搜|热榜|头条|要闻|时事|资讯|今日热点|发生了什么|有什么大事|\bnews\b|\bheadlines\b/i;

export function searchMode(query: string, original: string, suggested: unknown): WebSearchMode {
  const combined = original + ' ' + query;
  const isNews = suggested === 'today' || suggested === 'news' ||
    (newsQuery.test(combined) && !/新闻学|新闻传播专业|热搜榜怎么看|怎么上热搜/.test(original));
  if (!isNews) return 'web';
  return suggested === 'today' || todayQuery.test(combined) || /实时热榜|最新.{0,10}(热搜|热榜)/.test(combined)
    ? 'today' : 'news';
}

export function requestedTool(text: string): string | undefined {
  if (/^(别|不用|不要|先不|无需)/.test(text.trim())) return;
  if (/(?:定|设|加|建|创建|安排).{0,18}闹钟|闹钟.{0,12}(?:定|设)(?:到|在|成)/.test(text)) return 'alarm_prepare';
  if (/(?:加到|添加|写入|安排|建|保存|记到).{0,26}(?:日程|日历)/.test(text)) return 'calendar_prepare_event';
  if (/(?:查|看|什么|有哪些|有没有).{0,22}(?:日程|日历)/.test(text)) return 'calendar_read';
  if (/(?:帮我|请).{0,12}(?:写|拟|起草|发).{0,20}邮件/.test(text)) return 'gmail_prepare_send';
  if (/(?:生成|导出|做).{0,22}(?:文件|CSV|Markdown|TXT|JSON)/i.test(text)) return 'file_create';
  if (newsQuery.test(text) && /今天|今日|最新|最近|实时|热搜|热榜|发生了什么/.test(text) ||
      /^(?:帮我|请|给我)?(?:联网)?(?:搜|搜索|查找).{3,}/.test(text.trim())) return 'web_search';
}

export function buildAgentToolsSchema(opts: {
  settings: AppSettings;
  hasEmailConfigured: boolean;
  mcpServers: McpServerConfig[];
}): Array<Record<string, unknown>> {
  const tools: Array<Record<string, unknown>> = [];

  if (opts.settings.enableWebTools) {
    tools.push({
      type: 'function',
      function: {
        name: 'web_search',
        description: '联网搜索。新闻、热搜和今天发生的事使用有发布时间的新闻源；普通资料与事实使用网页搜索。',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: '保留用户搜索的主题和范围，可简化措辞' },
            mode: { type: 'string', enum: ['web', 'news', 'today'], description: '普通网页、近期新闻、今天的新闻与热搜' }
          },
          required: ['query']
        }
      }
    });

    tools.push({
      type: 'function',
      function: {
        name: 'web_read_page',
        description: '读取指定网址 URL 的网页全文内容',
        parameters: {
          type: 'object',
          properties: {
            url: { type: 'string', description: '完整的 http/https 网址' }
          },
          required: ['url']
        }
      }
    });
  }

  if (opts.settings.enableEmailTools && opts.hasEmailConfigured) {
    tools.push({
      type: 'function',
      function: {
        name: 'gmail_fetch_emails',
        description: '读取用户已绑定邮箱（Gmail/QQ/163/Outlook）的最近邮件、未读邮件或按关键词搜索邮件',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: '可选：按主题或发件人搜索的关键词，留空则看最近邮件' },
            unreadOnly: { type: 'boolean', description: '是否仅读取未读邮件' },
            limit: { type: 'number', description: '读取封数（1~10，默认 5）' }
          }
        }
      }
    });

    tools.push({
      type: 'function',
      function: {
        name: 'gmail_prepare_send',
        description: '为用户起草待发送邮件并生成确认卡片（需用户点击确认后才会真正发出）',
        parameters: {
          type: 'object',
          properties: {
            to: { type: 'string', description: '收件人邮箱地址' },
            subject: { type: 'string', description: '邮件主题' },
            body: { type: 'string', description: '邮件完整正文' }
          },
          required: ['to', 'subject', 'body']
        }
      }
    });
  }

  if (opts.settings.enableCalendarTools) {
    tools.push({
      type: 'function',
      function: {
        name: 'calendar_read',
        description: '查看系统日历内指定日期范围的日程。用户问今天、明天或本周安排时使用。',
        parameters: {
          type: 'object',
          properties: {
            startIso: { type: 'string', description: '查询开始时间 ISO8601，含时区' },
            endIso: { type: 'string', description: '查询结束时间 ISO8601，含时区' }
          },
          required: ['startIso', 'endIso']
        }
      }
    }, {
      type: 'function',
      function: {
        name: 'calendar_prepare_event',
        description: '为用户准备系统日历日程卡片，用户点击即可写入设备系统日历提醒',
        parameters: {
          type: 'object',
          properties: {
            title: { type: 'string', description: '日程标题' },
            startIso: { type: 'string', description: '开始时间 ISO8601 字符串，如 2026-12-05T15:00:00+08:00' },
            endIso: { type: 'string', description: '结束时间 ISO8601 字符串' },
            location: { type: 'string', description: '地点（可选）' },
            description: { type: 'string', description: '备注说明（可选）' }
          },
          required: ['title', 'startIso']
        }
      }
    });
  }

  tools.push({
    type: 'function',
    function: {
      name: 'file_create',
      description: '将用户要求导出的内容制成可保存的 TXT、Markdown、CSV 或 JSON 文件。不要把没有用户授权公开的内容写入文件。',
      parameters: {
        type: 'object',
        properties: { name: { type: 'string' }, content: { type: 'string' } },
        required: ['name', 'content']
      }
    }
  });
  if (opts.settings.enableCalendarTools) tools.push({
    type: 'function',
    function: {
      name: 'alarm_prepare',
      description: '为今天或下一次到达指定时刻准备系统闹钟，较远日期用日程。用户点卡片后交给系统时钟。',
      parameters: {
        type: 'object',
        properties: { title: { type: 'string' }, hour: { type: 'integer' }, minute: { type: 'integer' } },
        required: ['hour', 'minute']
      }
    }
  });

  // 合并已启用外部 MCP 服务器的工具
  for (const srv of opts.mcpServers) {
    if (!srv.enabled || !srv.cachedTools) continue;
    for (const mt of srv.cachedTools) {
      tools.push({
        type: 'function',
        function: {
          name: `mcp__${srv.id}__${mt.name}`,
          description: `[MCP:${srv.name}] ${mt.description || mt.name}`,
          parameters: mt.inputSchema || { type: 'object', properties: {} }
        }
      });
    }
  }

  return tools;
}

export async function executeSingleToolCall(
  call: { id: string; name: string; arguments: string },
  mcpServers: McpServerConfig[],
  search: { originalQuery: string; sourceNumbers: Map<string, number> }
): Promise<{ step: ToolExecutionStep; toolOutputForModel: string }> {
  let args: Record<string, unknown> = {};
  try {
    args = JSON.parse(call.arguments || '{}');
  } catch {
    args = {};
  }

  try {
    if (call.name === 'web_search') {
      const q = String(args.query || '').trim();
      if (!q || q.length > 300) throw new Error('请提供搜索内容');
      const mode = searchMode(q, search.originalQuery, args.mode);
      const results = (await auraBridge.toolWebSearch(q, mode)).map((source) => {
        const number = search.sourceNumbers.get(source.url) ?? search.sourceNumbers.size + 1;
        search.sourceNumbers.set(source.url, number);
        return { ...source, number };
      });
      const step: ToolExecutionStep = {
        id: call.id,
        toolName: call.name,
        displayTitle: mode === 'today' ? '今日新闻' : mode === 'news' ? '近期新闻' : `联网搜索「${q}」`,
        argsSummary: q,
        status: 'done',
        resultPreview: results.length ? undefined :
          mode === 'today' ? '今天暂未找到相关报道' : mode === 'news' ? '近期暂未找到相关报道' : '没有找到相关网页',
        sources: results
      };
      return { step, toolOutputForModel: JSON.stringify({
        mode, note: step.resultPreview,
        results: results.map((source) => ({ ...source,
          publishedLocal: source.publishedAt ? new Date(source.publishedAt).toLocaleString('zh-CN') : undefined
        }))
      }) };
    }

    if (call.name === 'web_read_page') {
      const url = String(args.url || '').trim();
      const page = await auraBridge.toolFetchWebPage(url);
      const step: ToolExecutionStep = {
        id: call.id,
        toolName: call.name,
        displayTitle: `阅读网页 ${page.title || url}`,
        argsSummary: url,
        status: 'done',
        resultPreview: (page.content || '').slice(0, 160),
        sources: [{ url, title: page.title || url }]
      };
      return { step, toolOutputForModel: JSON.stringify(page) };
    }

    if (call.name === 'gmail_fetch_emails') {
      const q = String(args.query || '').trim();
      const unreadOnly = Boolean(args.unreadOnly);
      const limit = Math.max(1, Math.min(10, Number(args.limit) || 5));
      const emails = await auraBridge.toolFetchEmails({ query: q, unreadOnly, limit });
      const step: ToolExecutionStep = {
        id: call.id,
        toolName: call.name,
        displayTitle: q ? `在邮箱中搜索「${q}」` : unreadOnly ? '读取最新未读邮件' : '查阅收件箱最近邮件',
        argsSummary: q || `最近 ${limit} 封`,
        status: 'done',
        resultPreview: emails.length ? undefined : '没有找到相关邮件',
        emails
      };
      return { step, toolOutputForModel: JSON.stringify(emails) };
    }

    if (call.name === 'gmail_prepare_send') {
      const to = String(args.to || '').trim();
      const subject = String(args.subject || '').trim();
      const body = String(args.body || '');
      const step: ToolExecutionStep = {
        id: call.id,
        toolName: call.name,
        displayTitle: `已起草邮件：致 ${to}`,
        argsSummary: subject,
        status: 'awaiting_approval',
        pendingAction: {
          type: 'send_email',
          to,
          subject,
          body
        }
      };
      return {
        step,
        toolOutputForModel:
          '已向用户展示待发送邮件确认卡片（收件人、主题、正文），请告知用户核对卡片内容并点击「确认发送」按钮即可发出。'
      };
    }

    if (call.name === 'calendar_read') {
      const startMs = Date.parse(String(args.startIso || ''));
      const endMs = Date.parse(String(args.endIso || ''));
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) throw new Error('请提供有效的日期范围');
      if (!await auraBridge.checkCalendarAccess()) throw new Error('请在设置的「日程与闹钟」中允许读取日历');
      const events = await auraBridge.listCalendar(startMs, endMs);
      return {
        step: {
          id: call.id, toolName: call.name, status: 'done', displayTitle: '日程', argsSummary: '', events,
          resultPreview: events.length ? undefined : '这段时间没有日程'
        },
        toolOutputForModel: JSON.stringify(events)
      };
    }

    if (call.name === 'calendar_prepare_event') {
      const title = String(args.title || '日程提醒');
      const startMs = Date.parse(String(args.startIso || ''));
      const endMs = args.endIso ? Date.parse(String(args.endIso)) : startMs + 3600_000;
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
        throw new Error('请提供有效的日程起止时间');
      }
      const location = String(args.location || '');
      const description = String(args.description || '');
      const hasCalendarAccess = await auraBridge.checkCalendarAccess().catch(() => false);
      const entries = hasCalendarAccess ? await auraBridge.listCalendar(startMs, endMs).catch(() => []) : [];
      const conflict = entries.find((event) => !event.allDay && event.startMs < endMs && event.endMs > startMs)?.title;
      const step: ToolExecutionStep = {
        conflict,
        id: call.id,
        toolName: call.name,
        displayTitle: `日程卡片：${title}`,
        argsSummary: new Date(startMs).toLocaleString('zh-CN'),
        status: 'awaiting_approval',
        pendingAction: {
          type: 'create_calendar',
          title,
          location,
          description,
          startMs,
          endMs
        }
      };
      return {
        step,
        toolOutputForModel:
          '已生成日程卡片。用户点「加到日程」并允许日历权限后写入，默认提前 10 分钟提醒。'
      };
    }

    if (call.name === 'alarm_prepare') {
      const { hour, minute } = args;
      if (typeof hour !== 'number' || !Number.isInteger(hour) || hour < 0 || hour > 23 ||
          typeof minute !== 'number' || !Number.isInteger(minute) || minute < 0 || minute > 59) {
        throw new Error('请提供有效的闹钟时间');
      }
      return {
        step: {
          id: call.id, toolName: call.name, displayTitle: '设置闹钟', argsSummary: '',
          status: 'awaiting_approval', pendingAction: { type: 'set_alarm', title: String(args.title || '提醒'), hour, minute }
        },
        toolOutputForModel: '已准备闹钟卡片，用户点击后可在系统时钟中设置。'
      };
    }

    if (call.name === 'file_create') {
      const file = await auraBridge.createTextFile(String(args.name || ''), String(args.content || ''));
      return {
        step: {
          id: call.id, toolName: call.name, displayTitle: file.name, argsSummary: '',
          status: 'done', file
        },
        toolOutputForModel: '文件已生成，用户可在卡片中预览内容并保存。'
      };
    }

    if (call.name.startsWith('mcp__')) {
      const parts = call.name.split('__');
      const srvId = parts[1];
      const remoteToolName = parts.slice(2).join('__');
      const srv = mcpServers.find((s) => s.id === srvId);
      if (!srv?.enabled) throw new Error('连接未开启');

      const rpcReq = {
        jsonrpc: '2.0',
        id: Date.now(),
        method: 'tools/call',
        params: {
          name: remoteToolName,
          arguments: args
        }
      };
      const res = await auraBridge.callMcpServer({
        serverId: srv.id,
        serverUrl: srv.url,
        rpcBodyJson: JSON.stringify(rpcReq)
      });
      const step: ToolExecutionStep = {
        id: call.id,
        toolName: call.name,
        displayTitle: `${srv.name} · ${remoteToolName}`,
        argsSummary: JSON.stringify(args).slice(0, 80),
        status: res.ok ? 'done' : 'error',
        resultPreview: res.body.slice(0, 180)
      };
      return { step, toolOutputForModel: res.body.slice(0, 8000) };
    }

    return {
      step: {
        id: call.id,
        toolName: call.name,
        displayTitle: `未知工具 ${call.name}`,
        argsSummary: '',
        status: 'error',
        resultPreview: '未注册的工具名称'
      },
      toolOutputForModel: 'Error: unknown tool'
    };
  } catch (err) {
    const errMsg = (err as Error)?.message || '执行失败';
    return {
      step: {
        id: call.id,
        toolName: call.name,
        displayTitle: `技能调用未完成 (${call.name})`,
        argsSummary: '',
        status: 'error',
        resultPreview: errMsg
      },
      toolOutputForModel: `工具执行报错: ${errMsg}`
    };
  }
}
