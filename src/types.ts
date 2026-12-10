export type ProviderProtocol = 'openai_compat' | 'anthropic';

export interface ProviderPreset {
  id: string;
  label: string;
  protocol: ProviderProtocol;
  defaultBaseUrl: string;
  placeholderModel: string;
  urlHint: string;
}

export interface ProviderConfig {
  id: string;
  name: string;
  protocol: ProviderProtocol;
  baseUrl: string;
  modelId: string;
  temperatureEnabled: boolean;
  temperature: number;
  toolMode?: 'native' | 'prompt' | 'off';
  lastReachable?: boolean;
  lastTextTestOk?: boolean;
  lastLatencyMs?: number;
  lastTestAt?: number;
  lastTestSummary?: string;
}

export interface ApiKeyInfo {
  hasKey: boolean;
  maskedKey: string;
}

export interface ConnectionTestResult {
  reachable: boolean;
  textTestOk: boolean;
  latencyMs: number;
  statusCode: number;
  humanMessage: string;
  nextStepHint: string;
  diagnosticText: string;
}

export interface FaceRegion { x: number; y: number; width: number; height: number }
export interface AvatarFace { eyes: FaceRegion[]; mouth: FaceRegion }

export type AvatarMediaType = 'default' | 'image' | 'gif' | 'video';

export interface RoleProfile {
  id: string;
  name: string;
  tagline: string;
  prompt: string;
  avatarType: AvatarMediaType;
  avatarMediaPath: string; // 如 "media/avatars/..." 或 Web DataURL
  avatarFace?: AvatarFace;
  avatarColor?: { hue: number; saturation: number };
  avatarCoverPath: string; // 静态首帧封面路径，用于顶栏、后台与省电态
  defaultProviderId?: string;
  defaultModelId?: string;
  temperatureEnabled: boolean;
  temperature: number;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
}

export interface ChatAttachment {
  id: string;
  kind: 'image' | 'document';
  name: string;
  mimeType: string;
  sizeBytes: number;
  // 图片附件使用私有文件相对路径或预览 URL
  mediaRelPath?: string;
  previewUrl?: string;
  // 文档附件（PDF / Word / Excel / 代码 / TXT）本地解析出的正文
  extractedText?: string;
  metaLabel?: string; // 如 "PDF · 6 页" / "Word 文档" / "清晰原图"
}

export type WebSearchMode = 'web' | 'news' | 'today';

export interface WebSource {
  url: string;
  title: string;
  snippet?: string;
  image?: string;
  number?: number;
  publisher?: string;
  publishedAt?: number;
}

export interface MailPreview {
  subject?: string;
  from?: string;
  date?: string;
  snippet?: string;
  bodyPreview?: string;
}

export interface CalendarEntry {
  title: string;
  startMs: number;
  endMs: number;
  location?: string;
  allDay?: boolean;
}

export interface AgentFile {
  name: string;
  mime: string;
  relPath: string;
  sizeBytes: number;
  preview: string;
}

export interface ToolExecutionStep {
  id: string;
  toolName: string;
  displayTitle: string;
  argsSummary: string;
  status: 'running' | 'done' | 'awaiting_approval' | 'approved' | 'rejected' | 'error';
  resultPreview?: string;
  sources?: WebSource[];
  emails?: MailPreview[];
  file?: AgentFile;
  completedAt?: number;
  actionReceipt?: 'calendar_written' | 'alarm_confirmed' | 'alarm_requested' | 'alarm_opened';
  events?: CalendarEntry[];
  conflict?: string;
  // 待用户点击确认的敏感动作载荷（如发邮件 / 建日历日程）
  pendingAction?: {
    type: 'send_email' | 'create_calendar' | 'set_alarm';
    hour?: number;
    minute?: number;
    to?: string;
    subject?: string;
    body?: string;
    title?: string;
    description?: string;
    location?: string;
    startMs?: number;
    endMs?: number;
  };
}

export interface MemoryEventBadge {
  memoryId: string;
  summary: string;
  isPendingSuggestion?: boolean;
  revoked?: boolean;
  updated?: boolean;
}

export type MessageStatus = 'streaming' | 'done' | 'interrupted' | 'error';

export interface MessageVariant {
  content: string;
  reasoning: string;
  status: MessageStatus;
  errorText?: string;
  modelUsed: string;
  providerName: string;
  toolSteps?: ToolExecutionStep[];
  createdAt: number;
}

export interface ChatMessage {
  id: string;
  sessionId: string;
  role: 'user' | 'assistant';
  content: string;
  reasoning: string;
  status: MessageStatus;
  requestId?: string;
  errorText?: string;
  modelUsed?: string;
  providerName?: string;
  attachments?: ChatAttachment[];
  toolSteps?: ToolExecutionStep[];
  memoryBadges?: MemoryEventBadge[];
  variants: MessageVariant[];
  activeVariantIndex: number;
  createdAt: number;
  updatedAt: number;
}

export interface ChatSession {
  id: string;
  roleId: string;
  title: string;
  pinned: boolean;
  sessionModelOverride?: {
    providerId: string;
    modelId: string;
  };
  createdAt: number;
  updatedAt: number;
}

export type MemoryCategory = 'about_me' | 'preference' | 'recent' | 'agreement';

export interface PendingMemorySuggestion {
  proposedContent: string;
  sourceQuote: string;
  sourceSessionId?: string;
  proposedAt: number;
}

export interface MemoryItem {
  id: string;
  roleId: string;
  category: MemoryCategory;
  subjectKey: string;
  content: string;
  sourceQuote: string;
  sourceSessionId?: string;
  sourceMsgId?: string;
  temporalType: 'permanent' | 'ephemeral';
  expiresAt: number; // 0 表示永久，>0 表示到期时间戳
  starred: boolean;
  userLocked: boolean;
  pendingSuggestion?: PendingMemorySuggestion;
  version: number;
  status: 'active' | 'revoked' | 'invalidated';
  createdAt: number;
  updatedAt: number;
}

export interface SessionSummaryChunk {
  id: string;
  sessionId: string;
  startMsgTime: number;
  endMsgTime: number;
  summaryText: string;
  status: 'active' | 'invalidated';
  createdAt: number;
}

export interface DailyBudgetStats {
  dayKey: string;
  usedCalls: number;
  usedTokens: number;
  allExact: boolean;
}

export interface SkillDefinition {
  id: string;
  name: string;
  description: string;
  instructions: string; // SKILL.md 完整工作流指令
  enabled: boolean;
  builtIn?: boolean;
  createdAt: number;
}

export interface McpServerConfig {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  hasToken?: boolean;
  cachedTools?: Array<{
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
  }>;
}

export interface VoiceSettings {
  ttsMode: 'offline' | 'system' | 'cloud';
  autoSpeakOnVoiceInput: boolean;
  sttProviderId: string;
  sttBaseUrl: string;
  sttModel: string; // 默认 FunAudioLLM/SenseVoiceSmall
  ttsProviderId: string;
  ttsBaseUrl: string;
  ttsModel: string; // 默认 FunAudioLLM/CosyVoice2-0.5B
  ttsVoice: string; // 默认 FunAudioLLM/CosyVoice2-0.5B:anna
}

export interface AppSettings {
  theme: 'system' | 'light' | 'dark';
  imageQuality?: 'standard' | 'high';
  fontSize: 'sm' | 'md' | 'lg';
  hapticsEnabled: boolean;
  userName: string;
  timeAwareEnabled: boolean;
  reduceMotion: boolean;
  activeProviderId: string;
  activeRoleId: string;
  // 长期记忆与省 Token 压缩预算设置
  autoMemoryEnabled: boolean;
  backgroundProviderId: string; // 可指定便宜快模型渠道负责提炼与摘要
  backgroundModelId: string;
  maxDailyBgCalls: number;
  maxDailyBgTokens: number;
  autoCompressEnabled: boolean;
  // 内置智能体原生工具总开关
  enableWebTools: boolean;
  enableEmailTools: boolean;
  enableCalendarTools: boolean;
  voice: VoiceSettings;
}

export interface StreamChunkEvent {
  requestId: string;
  sessionId: string;
  assistantMsgId: string;
  content: string;
  reasoning: string;
  done: boolean;
  status: MessageStatus;
  errorText?: string;
  toolCallsJson?: string;
  toolProtocolRejected?: boolean;
}
