import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import type {
  AgentFile,
  CalendarEntry,
  ApiKeyInfo,
  MailPreview,
  WebSearchMode,
  WebSource,
  ChatMessage,
  ChatSession,
  ConnectionTestResult,
  DailyBudgetStats,
  MemoryItem,
  ProviderProtocol,
  RoleProfile,
  SessionSummaryChunk,
  StreamChunkEvent
} from '../types';
import {
  buildChatEndpoint,
  buildModelsEndpoint,
  isTemperatureSupported,
  normalizeBaseUrl,
  splitInlineThinkTag,
  translateHttpError
} from '../utils/urlAndPrompts';

export interface ApiWireMessage {
  role: 'user' | 'assistant' | 'tool';
  content: string;
  imageRelPaths?: string[];
  tool_call_id?: string;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
}

export type SpeechState = { requestId: string; speaking: boolean; level?: number; error?: string };
export type SystemAccess = 'microphone' | 'calendar' | 'notifications' | 'clock';
export type SystemAccessState = 'granted' | 'prompt' | 'settings' | 'managed' | 'unavailable';
export type SystemPermissions = Record<SystemAccess, SystemAccessState>;

export interface AuraNativePlugin {
  initApp(): Promise<{
    platform: string;
    recoveredCount: number;
    reduceMotion: boolean;
    fontScale?: number;
    filesDirPath?: string;
  }>;
  animationPreferences(): Promise<{ reduceMotion: boolean }>;
  getKv(opts: { key: string }): Promise<{ value: string }>;
  putKv(opts: { key: string; value: string }): Promise<void>;
  getSettings(): Promise<{ settingsJson: string; providersJson: string }>;
  saveSettings(opts: { settingsJson: string; providersJson: string }): Promise<void>;
  saveApiKey(opts: { providerId: string; apiKey: string }): Promise<ApiKeyInfo>;
  getApiKeyInfo(opts: { providerId: string }): Promise<ApiKeyInfo>;
  deleteApiKey(opts: { providerId: string }): Promise<void>;

  listRoles(): Promise<{ rolesJson: string }>;
  upsertRole(opts: { roleJson: string }): Promise<void>;
  deleteRole(opts: { id: string }): Promise<void>;

  listSessions(opts: { roleId: string; search?: string }): Promise<{ sessionsJson: string }>;
  upsertSession(opts: { sessionJson: string }): Promise<void>;
  countSessionDerivedMemories(opts: { id: string }): Promise<{ count: number }>;
  deleteSession(opts: { id: string }): Promise<{ invalidatedMemories: number }>;

  listMessages(opts: { sessionId: string }): Promise<{ messagesJson: string }>;
  upsertMessage(opts: { messageJson: string }): Promise<void>;

  listMemories(opts: { roleId: string; includeInactive?: boolean }): Promise<{ memoriesJson: string }>;
  saveUserMemory(opts: { memoryJson: string }): Promise<{ memoryJson: string }>;
  applyMemoryProposals(opts: {
    batchKey: string;
    roleId: string;
    sessionId: string;
    upToMsgTime: number;
    proposalsJson: string;
  }): Promise<{ resultJson: string }>;
  getLastProcessedMsgTime(opts: { sessionId: string }): Promise<{ upToMsgTime: number }>;

  listSessionSummaries(opts: { sessionId: string }): Promise<{ summariesJson: string }>;
  saveSessionSummary(opts: { summaryJson: string }): Promise<void>;

  getBudgetStats(): Promise<{ statsJson: string }>;
  completeWithBudget(opts: {
    taskId: string;
    taskType: 'memory' | 'summary';
    roleId: string;
    reserveTokens: number;
    maxDailyCalls: number;
    maxDailyTokens: number;
    providerId: string;
    protocol: ProviderProtocol;
    baseUrl: string;
    modelId: string;
    systemPrompt: string;
    userPrompt: string;
  }): Promise<{
    ok: boolean;
    budgetBlocked?: boolean;
    reason?: string;
    text?: string;
    actualTokens?: number;
    isExact?: boolean;
  }>;

  saveMedia(opts: {
    subDir: string;
    fileName: string;
    base64Data: string;
  }): Promise<{ relPath: string; absPath: string; sizeBytes: number }>;
  exportAgentFile(opts: { relPath: string; fileName: string; mime: string }): Promise<{ ok?: boolean; cancelled?: boolean }>;
  checkCalendarAccess(): Promise<{ granted: boolean }>;
  systemPermissions(): Promise<SystemPermissions>;
  requestSystemAccess(opts: { permission: SystemAccess }): Promise<SystemPermissions>;
  listCalendar(opts: { startMs: number; endMs: number }): Promise<{ eventsJson: string }>;
  setAlarm(opts: { hour: number; minute: number; title: string; showUi: boolean }):
    Promise<{ state: 'confirmed' | 'requested' | 'opened' }>;
  submitAvatar(opts: { providerId: string; image: string; prompt: string }): Promise<{ requestId: string }>;
  pollAvatar(opts: { providerId: string; requestId: string }): Promise<{ status: string; relPath?: string }>;
  exportBackupZip(): Promise<{ ok?: boolean; cancelled?: boolean; countsJson?: string }>;
  pickAndInspectBackupZip(): Promise<{ ok?: boolean; cancelled?: boolean; manifestJson?: string }>;
  confirmRestoreBackupZip(): Promise<{ ok: boolean; countsJson?: string }>;

  saveEmailConfig(opts: {
    email: string;
    appPassword?: string;
    customImap?: string;
    customSmtp?: string;
  }): Promise<{ ok: boolean; hasPassword: boolean }>;
  getEmailConfig(): Promise<{ metaJson: string; hasPassword: boolean; maskedPassword: string }>;
  testEmailConnection(opts: {
    email: string;
    appPassword?: string;
    customImap?: string;
    customSmtp?: string;
  }): Promise<{ ok: boolean; message: string; unreadCount: number }>;
  toolFetchEmails(opts: {
    query?: string;
    unreadOnly?: boolean;
    limit?: number;
  }): Promise<{ emailsJson: string }>;
  confirmSendEmail(opts: { to: string; subject: string; body: string }): Promise<{ ok: boolean }>;

  toolWebSearch(opts: { query: string; mode: WebSearchMode }): Promise<{ resultsJson: string }>;
  toolFetchWebPage(opts: { url: string }): Promise<{ pageJson: string }>;
  createCalendarEvent(opts: {
    title: string;
    description?: string;
    location?: string;
    startMs?: number;
    endMs?: number;
  }): Promise<{ eventUri: string }>;
  callMcpServer(opts: {
    serverId: string;
    serverUrl: string;
    tempToken?: string;
    rpcBodyJson: string;
  }): Promise<{ ok: boolean; statusCode: number; body: string }>;

  voicePackStatus(): Promise<{ status: string; progress: number; sizeBytes: number }>;
  downloadVoicePack(): Promise<void>;
  removeVoicePack(): Promise<void>;
  checkVoiceCapabilities(): Promise<{
    systemTtsReady: boolean;
    chineseTtsSupported: boolean;
    systemSttAvailable: boolean;
    micGranted: boolean;
  }>;
  startVoiceRecording(): Promise<{ started: boolean }>;
  pollRecordingLevel(): Promise<{ level: number; partial: string; endpoint: boolean }>;
  cancelVoiceRecording(): Promise<void>;
  finishAndTranscribeRecording(): Promise<{ text: string }>;
  speakText(opts: {
    text: string;
    mode: 'offline' | 'system' | 'cloud';
    requestId: string;
    providerId?: string;
    baseUrl?: string;
    model?: string;
    voice?: string;
  }): Promise<{ ok: boolean }>;
  stopSpeaking(opts: { requestId?: string }): Promise<void>;

  fetchModels(opts: {
    providerId: string;
    protocol: ProviderProtocol;
    baseUrl: string;
    tempApiKey?: string;
  }): Promise<{ ok: boolean; models: string[]; statusCode: number; errorMessage?: string }>;
  testConnection(opts: {
    providerId: string;
    protocol: ProviderProtocol;
    baseUrl: string;
    modelId: string;
    tempApiKey?: string;
  }): Promise<ConnectionTestResult>;
  startChatStream(opts: {
    requestId: string;
    sessionId: string;
    assistantMsgJson: string;
    userMsgJson?: string;
    providerId: string;
    protocol: ProviderProtocol;
    baseUrl: string;
    modelId: string;
    apiMessagesJson: string;
    toolsJson: string;
    systemPrompt: string;
    temperature?: number;
    skipInitialDbInsert?: boolean;
  }): Promise<{ started: boolean }>;
  stopChatStream(opts: { requestId: string }): Promise<void>;

  addListener(
    eventName: 'streamChunk',
    listenerFunc: (event: StreamChunkEvent) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'windowInsets',
    listenerFunc: (event: { top: number; bottom: number; ime: number }) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'ttsState',
    listenerFunc: (event: SpeechState) => void
  ): Promise<PluginListenerHandle>;
}

const NativeBridge = registerPlugin<AuraNativePlugin>('AuraNative');

// ================== Web IndexedDB 回退实现（供浏览器预览与本地自动化测试） ==================

const WEB_DB_NAME = 'aura_v2_web_db';
const WEB_DB_VERSION = 2;

function openWebDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(WEB_DB_NAME, WEB_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of ['kv', 'keys']) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
      }
      for (const keyed of ['roles', 'sessions', 'messages', 'memories', 'summaries', 'batches', 'budget']) {
        if (!db.objectStoreNames.contains(keyed)) {
          db.createObjectStore(keyed, { keyPath: 'id' });
        }
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet<T>(storeName: string, key: string): Promise<T | undefined> {
  const db = await openWebDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error);
  });
}

async function idbPut<T>(storeName: string, value: T, key?: string): Promise<void> {
  const db = await openWebDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    if (key !== undefined) store.put(value, key);
    else store.put(value);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbDelete(storeName: string, key: string): Promise<void> {
  const db = await openWebDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbGetAll<T>(storeName: string): Promise<T[]> {
  const db = await openWebDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve((req.result as T[]) || []);
    req.onerror = () => reject(req.error);
  });
}

function maskKey(key: string): string {
  const k = (key || '').trim();
  if (!k) return '';
  if (k.length <= 8) return '••••' + k.slice(-2);
  return `${k.slice(0, 4)}••••${k.slice(-4)}`;
}

const webStreamListeners = new Set<(ev: StreamChunkEvent) => void>();
const webTtsListeners = new Set<(ev: SpeechState) => void>();
let webSpeechOwner = '';
const webActiveAborts = new Map<string, AbortController>();

const isNative = Capacitor.isNativePlatform();

export const auraBridge = {
  isNative,

  async animationPreferences() {
    if (isNative) return (await NativeBridge.animationPreferences()).reduceMotion;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  },

  async initApp(): Promise<{
    platform: string;
    recoveredCount: number;
    reduceMotion: boolean;
    fontScale: number;
    filesDirPath: string;
  }> {
    if (isNative) {
      const res = await NativeBridge.initApp();
      await NativeBridge.addListener('windowInsets', (insets) => {
        const root = document.documentElement;
        root.style.setProperty('--safe-top', `${insets.top}px`);
        root.style.setProperty('--safe-bottom', `${insets.bottom}px`);
        root.style.setProperty('--aura-native-ime', `${insets.ime}px`);
        window.dispatchEvent(new Event('auraViewport'));
      });
      return {
        platform: res.platform,
        recoveredCount: res.recoveredCount,
        reduceMotion: res.reduceMotion,
        fontScale: res.fontScale || 1,
        filesDirPath: res.filesDirPath || ''
      };
    }

    const allMsgs = await idbGetAll<ChatMessage>('messages');
    let recoveredCount = 0;
    for (const m of allMsgs) {
      if (m.status === 'streaming') {
        await idbPut('messages', {
          ...m,
          status: 'interrupted',
          errorText: m.errorText || '上次退出，已恢复最后保存片段',
          updatedAt: Date.now()
        });
        recoveredCount++;
      }
    }
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false;
    return { platform: 'web', recoveredCount, reduceMotion, fontScale: 1, filesDirPath: '' };
  },

  async getKv(key: string): Promise<string> {
    if (isNative) {
      const r = await NativeBridge.getKv({ key });
      return r.value || '';
    }
    return (await idbGet<string>('kv', key)) || '';
  },

  async putKv(key: string, value: string): Promise<void> {
    if (isNative) {
      await NativeBridge.putKv({ key, value });
      return;
    }
    await idbPut('kv', value, key);
  },

  async getSettings(): Promise<{ settingsJson: string; providersJson: string }> {
    if (isNative) return NativeBridge.getSettings();
    return {
      settingsJson: (await idbGet<string>('kv', 'settings')) || '',
      providersJson: (await idbGet<string>('kv', 'providers')) || ''
    };
  },

  async saveSettings(settingsJson: string, providersJson: string): Promise<void> {
    if (isNative) {
      await NativeBridge.saveSettings({ settingsJson, providersJson });
      return;
    }
    await idbPut('kv', settingsJson, 'settings');
    await idbPut('kv', providersJson, 'providers');
  },

  async saveApiKey(providerId: string, apiKey: string): Promise<ApiKeyInfo> {
    const clean = apiKey.trim();
    if (isNative) return NativeBridge.saveApiKey({ providerId, apiKey: clean });
    await idbPut('keys', clean, providerId);
    return { hasKey: Boolean(clean), maskedKey: maskKey(clean) };
  },

  async getApiKeyInfo(providerId: string): Promise<ApiKeyInfo> {
    if (isNative) return NativeBridge.getApiKeyInfo({ providerId });
    const saved = (await idbGet<string>('keys', providerId)) || '';
    return { hasKey: Boolean(saved), maskedKey: maskKey(saved) };
  },

  async deleteApiKey(providerId: string): Promise<void> {
    if (isNative) {
      await NativeBridge.deleteApiKey({ providerId });
      return;
    }
    await idbDelete('keys', providerId);
  },

  async listRoles(): Promise<RoleProfile[]> {
    if (isNative) {
      const { rolesJson } = await NativeBridge.listRoles();
      return JSON.parse(rolesJson || '[]') as RoleProfile[];
    }
    const all = await idbGetAll<RoleProfile>('roles');
    return all.sort((a, b) => a.sortOrder - b.sortOrder);
  },

  async upsertRole(role: RoleProfile): Promise<void> {
    if (isNative) {
      await NativeBridge.upsertRole({ roleJson: JSON.stringify(role) });
      return;
    }
    await idbPut('roles', role);
  },

  async deleteRole(id: string): Promise<void> {
    if (isNative) {
      await NativeBridge.deleteRole({ id });
      return;
    }
    if (id === 'role-aura') return;
    await idbDelete('roles', id);
  },

  async listSessions(roleId: string, search = ''): Promise<ChatSession[]> {
    if (isNative) {
      const { sessionsJson } = await NativeBridge.listSessions({ roleId, search });
      return JSON.parse(sessionsJson || '[]') as ChatSession[];
    }
    const all = await idbGetAll<ChatSession>('sessions');
    const q = search.trim().toLowerCase();
    let filtered = all.filter((s) => s.roleId === roleId);
    if (q) {
      const msgs = await idbGetAll<ChatMessage>('messages');
      const hitIds = new Set(
        msgs.filter((m) => m.content.toLowerCase().includes(q)).map((m) => m.sessionId)
      );
      filtered = filtered.filter((s) => s.title.toLowerCase().includes(q) || hitIds.has(s.id));
    }
    return filtered.sort((a, b) => (a.pinned !== b.pinned ? (a.pinned ? -1 : 1) : b.updatedAt - a.updatedAt));
  },

  async upsertSession(session: ChatSession): Promise<void> {
    if (isNative) {
      await NativeBridge.upsertSession({ sessionJson: JSON.stringify(session) });
      return;
    }
    await idbPut('sessions', session);
  },

  async countSessionDerivedMemories(sessionId: string): Promise<number> {
    if (isNative) {
      const r = await NativeBridge.countSessionDerivedMemories({ id: sessionId });
      return r.count || 0;
    }
    const all = await idbGetAll<MemoryItem>('memories');
    return all.filter(
      (m) => m.sourceSessionId === sessionId && m.status === 'active' && !m.userLocked
    ).length;
  },

  async deleteSession(id: string): Promise<number> {
    if (isNative) {
      const r = await NativeBridge.deleteSession({ id });
      return r.invalidatedMemories || 0;
    }
    await idbDelete('sessions', id);
    const msgs = await idbGetAll<ChatMessage>('messages');
    for (const m of msgs) if (m.sessionId === id) await idbDelete('messages', m.id);
    const mems = await idbGetAll<MemoryItem>('memories');
    let inv = 0;
    for (const m of mems) {
      if (m.sourceSessionId === id && m.status === 'active' && !m.userLocked) {
        await idbPut('memories', { ...m, status: 'invalidated', updatedAt: Date.now() });
        inv++;
      }
    }
    return inv;
  },

  async listMessages(sessionId: string): Promise<ChatMessage[]> {
    if (isNative) {
      const { messagesJson } = await NativeBridge.listMessages({ sessionId });
      return JSON.parse(messagesJson || '[]') as ChatMessage[];
    }
    const all = await idbGetAll<ChatMessage>('messages');
    return all.filter((m) => m.sessionId === sessionId).sort((a, b) => a.createdAt - b.createdAt);
  },

  async upsertMessage(message: ChatMessage): Promise<void> {
    if (isNative) {
      await NativeBridge.upsertMessage({ messageJson: JSON.stringify(message) });
      return;
    }
    await idbPut('messages', message);
  },

  async listMemories(roleId: string, includeInactive = false): Promise<MemoryItem[]> {
    if (isNative) {
      const { memoriesJson } = await NativeBridge.listMemories({ roleId, includeInactive });
      return JSON.parse(memoriesJson || '[]') as MemoryItem[];
    }
    const all = await idbGetAll<MemoryItem>('memories');
    return all
      .filter((m) => m.roleId === roleId && (includeInactive || m.status === 'active'))
      .sort((a, b) => (a.starred !== b.starred ? (a.starred ? -1 : 1) : b.updatedAt - a.updatedAt));
  },

  async saveUserMemory(mem: MemoryItem): Promise<MemoryItem> {
    if (isNative) {
      const { memoryJson } = await NativeBridge.saveUserMemory({ memoryJson: JSON.stringify(mem) });
      return JSON.parse(memoryJson) as MemoryItem;
    }
    const next = { ...mem, version: (mem.version || 0) + 1, updatedAt: Date.now() };
    await idbPut('memories', next);
    return next;
  },

  async applyMemoryProposals(opts: {
    batchKey: string;
    roleId: string;
    sessionId: string;
    upToMsgTime: number;
    proposals: Array<Record<string, unknown>>;
  }): Promise<{ applied: MemoryItem[]; pending: MemoryItem[] }> {
    if (isNative) {
      const { resultJson } = await NativeBridge.applyMemoryProposals({
        batchKey: opts.batchKey,
        roleId: opts.roleId,
        sessionId: opts.sessionId,
        upToMsgTime: opts.upToMsgTime,
        proposalsJson: JSON.stringify(opts.proposals)
      });
      const parsed = JSON.parse(resultJson || '{}');
      return {
        applied: (parsed.applied || []) as MemoryItem[],
        pending: (parsed.pending || []) as MemoryItem[]
      };
    }

    const existingBatch = await idbGet<{ id: string }>('batches', opts.batchKey);
    if (existingBatch) return { applied: [], pending: [] };
    const applied: MemoryItem[] = [];
    const pending: MemoryItem[] = [];
    const now = Date.now();
    for (const p of opts.proposals) {
      const content = String(p.content || '').trim();
      if (!content || p.action === 'NONE') continue;
      const newMem: MemoryItem = {
        id: `mem_${now}_${Math.random().toString(36).slice(2, 6)}`,
        roleId: opts.roleId,
        category: (p.category as MemoryItem['category']) || 'about_me',
        subjectKey: String(p.subjectKey || content.slice(0, 10)),
        content,
        sourceQuote: String(p.sourceQuote || ''),
        sourceSessionId: opts.sessionId,
        sourceMsgId: String(p.sourceMsgId || ''),
        temporalType: p.temporalType === 'ephemeral' ? 'ephemeral' : 'permanent',
        expiresAt: Number(p.expiresAt || 0),
        starred: false,
        userLocked: false,
        version: 1,
        status: 'active',
        createdAt: now,
        updatedAt: now
      };
      await idbPut('memories', newMem);
      applied.push(newMem);
    }
    await idbPut('batches', { id: opts.batchKey, upToMsgTime: opts.upToMsgTime });
    return { applied, pending };
  },

  async getLastProcessedMsgTime(sessionId: string): Promise<number> {
    if (isNative) {
      const r = await NativeBridge.getLastProcessedMsgTime({ sessionId });
      return r.upToMsgTime || 0;
    }
    return 0;
  },

  async listSessionSummaries(sessionId: string): Promise<SessionSummaryChunk[]> {
    if (isNative) {
      const { summariesJson } = await NativeBridge.listSessionSummaries({ sessionId });
      return JSON.parse(summariesJson || '[]') as SessionSummaryChunk[];
    }
    const all = await idbGetAll<SessionSummaryChunk>('summaries');
    return all
      .filter((s) => s.sessionId === sessionId && s.status === 'active')
      .sort((a, b) => a.endMsgTime - b.endMsgTime);
  },

  async saveSessionSummary(summary: SessionSummaryChunk): Promise<void> {
    if (isNative) {
      await NativeBridge.saveSessionSummary({ summaryJson: JSON.stringify(summary) });
      return;
    }
    await idbPut('summaries', summary);
  },

  async getBudgetStats(): Promise<DailyBudgetStats> {
    if (isNative) {
      const { statsJson } = await NativeBridge.getBudgetStats();
      return JSON.parse(statsJson) as DailyBudgetStats;
    }
    return { dayKey: new Date().toISOString().slice(0, 10), usedCalls: 0, usedTokens: 0, allExact: false };
  },

  async completeWithBudget(opts: {
    taskId: string;
    taskType: 'memory' | 'summary';
    roleId: string;
    reserveTokens: number;
    maxDailyCalls: number;
    maxDailyTokens: number;
    providerId: string;
    protocol: ProviderProtocol;
    baseUrl: string;
    modelId: string;
    systemPrompt: string;
    userPrompt: string;
  }) {
    const cleanBase = normalizeBaseUrl(opts.baseUrl, opts.protocol);
    if (isNative) {
      return NativeBridge.completeWithBudget({ ...opts, baseUrl: cleanBase });
    }
    const key = (await idbGet<string>('keys', opts.providerId)) || '';
    if (!key || !cleanBase) return { ok: false, reason: '未配置密钥' };
    const endpoint = buildChatEndpoint(cleanBase, opts.protocol);
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers:
        opts.protocol === 'anthropic'
          ? { 'Content-Type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' }
          : { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify(
        opts.protocol === 'anthropic'
          ? {
              model: opts.modelId,
              max_tokens: 1024,
              system: opts.systemPrompt,
              messages: [{ role: 'user', content: opts.userPrompt }]
            }
          : {
              model: opts.modelId,
              messages: [
                { role: 'system', content: opts.systemPrompt },
                { role: 'user', content: opts.userPrompt }
              ]
            }
      )
    });
    if (!resp.ok) return { ok: false, reason: `HTTP ${resp.status}` };
    const j = await resp.json();
    const text =
      opts.protocol === 'anthropic'
        ? j?.content?.[0]?.text || ''
        : j?.choices?.[0]?.message?.content || '';
    return { ok: true, text };
  },

  async saveMedia(subDir: string, fileName: string, base64Data: string) {
    if (isNative) {
      return NativeBridge.saveMedia({ subDir, fileName, base64Data });
    }
    return { relPath: base64Data, absPath: base64Data, sizeBytes: base64Data.length };
  },

  async createTextFile(requestedName: string, content: string): Promise<AgentFile> {
    const name = requestedName.trim().replace(/[^\p{L}\p{N} ._()-]/gu, '_').slice(-96);
    const extension = name.split('.').pop()?.toLowerCase();
    const types: Record<string, string> = {
      txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', json: 'application/json'
    };
    const mime = types[extension || ''];
    if (!name || !mime || !content || content.length > 180_000) throw new Error('可生成 TXT、Markdown、CSV 或 JSON 文件');
    const blob = new Blob([content], { type: mime });
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('文件生成失败'));
      reader.readAsDataURL(blob);
    });
    const { relPath } = await auraBridge.saveMedia('exports', crypto.randomUUID() + '.' + extension, dataUrl);
    return { name, mime, relPath, sizeBytes: blob.size, preview: content.slice(0, 1200) };
  },

  async exportAgentFile(file: AgentFile) {
    if (isNative) return NativeBridge.exportAgentFile({ relPath: file.relPath, fileName: file.name, mime: file.mime });
    const link = document.createElement('a');
    link.href = file.relPath;
    link.download = file.name;
    link.click();
    return { ok: true };
  },

  async checkCalendarAccess() {
    return isNative && (await NativeBridge.checkCalendarAccess()).granted;
  },

  async systemPermissions(): Promise<SystemPermissions | null> {
    return isNative ? NativeBridge.systemPermissions() : null;
  },

  async requestSystemAccess(permission: SystemAccess) {
    if (!isNative) throw new Error('请在 Android 上管理系统权限');
    return NativeBridge.requestSystemAccess({ permission });
  },

  async listCalendar(startMs: number, endMs: number): Promise<CalendarEntry[]> {
    if (!isNative) return [];
    return JSON.parse((await NativeBridge.listCalendar({ startMs, endMs })).eventsJson);
  },

  async setAlarm(hour: number, minute: number, title: string, showUi = false) {
    if (!isNative) throw new Error('请在 Android 上设置闹钟');
    return NativeBridge.setAlarm({ hour, minute, title, showUi });
  },

  async submitAvatar(providerId: string, image: string, prompt: string) {
    if (!isNative) throw new Error('请在 Android 上生成云端形象');
    return NativeBridge.submitAvatar({ providerId, image, prompt });
  },

  async pollAvatar(providerId: string, requestId: string) {
    if (!isNative) throw new Error('请在 Android 上查看生成进度');
    return NativeBridge.pollAvatar({ providerId, requestId });
  },

  async exportBackupZip() {
    if (isNative) return NativeBridge.exportBackupZip();
    throw new Error('备份归档导出请在 Android 客户端中使用系统文件选择器执行');
  },

  async pickAndInspectBackupZip() {
    if (isNative) return NativeBridge.pickAndInspectBackupZip();
    throw new Error('归档恢复请在 Android 客户端中使用');
  },

  async confirmRestoreBackupZip() {
    if (isNative) return NativeBridge.confirmRestoreBackupZip();
    throw new Error('归档恢复请在 Android 客户端中使用');
  },

  // 邮箱、联网、日历与 MCP
  async saveEmailConfig(opts: {
    email: string;
    appPassword?: string;
    customImap?: string;
    customSmtp?: string;
  }) {
    if (isNative) return NativeBridge.saveEmailConfig(opts);
    await idbPut('kv', JSON.stringify({ email: opts.email }), 'email_account_meta');
    if (opts.appPassword) await idbPut('keys', opts.appPassword, 'connector_email_pwd');
    return { ok: true, hasPassword: true };
  },

  async getEmailConfig() {
    if (isNative) return NativeBridge.getEmailConfig();
    const metaJson = (await idbGet<string>('kv', 'email_account_meta')) || '';
    const pwd = (await idbGet<string>('keys', 'connector_email_pwd')) || '';
    return { metaJson, hasPassword: Boolean(pwd), maskedPassword: maskKey(pwd) };
  },

  async testEmailConnection(opts: {
    email: string;
    appPassword?: string;
    customImap?: string;
    customSmtp?: string;
  }) {
    if (isNative) return NativeBridge.testEmailConnection(opts);
    throw new Error('IMAP SSL 原生邮箱直连需在 Android 真机 APK 中运行');
  },

  async toolFetchEmails(opts: { query?: string; unreadOnly?: boolean; limit?: number }): Promise<MailPreview[]> {
    if (isNative) {
      const { emailsJson } = await NativeBridge.toolFetchEmails(opts);
      return JSON.parse(emailsJson || '[]');
    }
    throw new Error('邮箱读取需在 Android 真机中运行');
  },

  async confirmSendEmail(opts: { to: string; subject: string; body: string }) {
    if (isNative) return NativeBridge.confirmSendEmail(opts);
    throw new Error('SMTP 发信需在 Android 真机中运行');
  },

  async toolWebSearch(query: string, mode: WebSearchMode): Promise<WebSource[]> {
    if (isNative) {
      const { resultsJson } = await NativeBridge.toolWebSearch({ query, mode });
      return JSON.parse(resultsJson || '[]');
    }
    return [];
  },

  async toolFetchWebPage(url: string) {
    if (isNative) {
      const { pageJson } = await NativeBridge.toolFetchWebPage({ url });
      return JSON.parse(pageJson || '{}');
    }
    return { url, title: '', content: '网页阅读需在原生环境运行以绕过浏览器跨域限制' };
  },

  async createCalendarEvent(opts: {
    title: string;
    description?: string;
    location?: string;
    startMs?: number;
    endMs?: number;
  }) {
    if (isNative) return NativeBridge.createCalendarEvent(opts);
    throw new Error('请在 Android 上写入系统日历');
  },

  async callMcpServer(opts: {
    serverId: string;
    serverUrl: string;
    tempToken?: string;
    rpcBodyJson: string;
  }) {
    if (isNative) return NativeBridge.callMcpServer(opts);
    const resp = await fetch(opts.serverUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(opts.tempToken ? { Authorization: `Bearer ${opts.tempToken}` } : {})
      },
      body: opts.rpcBodyJson
    });
    return { ok: resp.ok, statusCode: resp.status, body: await resp.text() };
  },

  // 语音听写与朗读
  async voicePackStatus() {
    if (isNative) return NativeBridge.voicePackStatus();
    return { status: 'missing', progress: 0, sizeBytes: 53_517_430 };
  },
  async downloadVoicePack() {
    if (!isNative) throw new Error('请在 Android 上下载语音包');
    await NativeBridge.downloadVoicePack();
  },
  async removeVoicePack() {
    if (isNative) await NativeBridge.removeVoicePack();
  },

  async checkVoiceCapabilities() {
    if (isNative) return NativeBridge.checkVoiceCapabilities();
    const hasWebSpeech = 'speechSynthesis' in window;
    return {
      systemTtsReady: hasWebSpeech,
      chineseTtsSupported: hasWebSpeech,
      systemSttAvailable: false,
      micGranted: false
    };
  },

  async startVoiceRecording() {
    if (isNative) return NativeBridge.startVoiceRecording();
    throw new Error('原生 AAC 麦克风录音请在 Android 客户端中使用');
  },

  async pollRecordingLevel() {
    if (isNative) return NativeBridge.pollRecordingLevel();
    return { level: 0, partial: '', endpoint: false };
  },

  async cancelVoiceRecording() {
    if (isNative) await NativeBridge.cancelVoiceRecording();
  },

  async finishAndTranscribeRecording() {
    if (isNative) return (await NativeBridge.finishAndTranscribeRecording()).text;
    return '';
  },

  async speakText(opts: {
    text: string;
    mode: 'offline' | 'system' | 'cloud';
    requestId: string;
    providerId?: string;
    baseUrl?: string;
    model?: string;
    voice?: string;
  }) {
    if (isNative) {
      const cleanBase = opts.baseUrl ? normalizeBaseUrl(opts.baseUrl, 'openai_compat') : '';
      return NativeBridge.speakText({ ...opts, baseUrl: cleanBase });
    }
    if ('speechSynthesis' in window) {
      await auraBridge.stopSpeaking();
      const requestId = opts.requestId;
      webSpeechOwner = requestId;
      const u = new SpeechSynthesisUtterance(opts.text);
      u.lang = 'zh-CN';
      const report = (speaking: boolean, error?: string) => {
        if (webSpeechOwner !== requestId) return;
        if (!speaking) webSpeechOwner = '';
        webTtsListeners.forEach((fn) => fn({ requestId, speaking, error }));
      };
      u.onstart = () => report(true);
      u.onend = () => report(false);
      u.onerror = () => report(false, '浏览器暂时无法朗读');
      window.speechSynthesis.speak(u);
    } else {
      throw new Error('此设备没有可用的朗读声音');
    }
    return { ok: true };
  },

  async stopSpeaking(requestId?: string) {
    if (isNative) {
      await NativeBridge.stopSpeaking({ requestId });
      return;
    }
    if ('speechSynthesis' in window && (!requestId || webSpeechOwner === requestId)) {
      const owner = webSpeechOwner;
      webSpeechOwner = '';
      window.speechSynthesis.cancel();
      if (owner) webTtsListeners.forEach((fn) => fn({ requestId: owner, speaking: false }));
    }
  },

  async onTtsState(cb: (ev: SpeechState) => void): Promise<() => void> {
    if (isNative) {
      const h = await NativeBridge.addListener('ttsState', cb);
      return () => void h.remove();
    }
    webTtsListeners.add(cb);
    return () => webTtsListeners.delete(cb);
  },

  async fetchModels(opts: {
    providerId: string;
    protocol: ProviderProtocol;
    baseUrl: string;
    tempApiKey?: string;
  }) {
    const cleanBase = normalizeBaseUrl(opts.baseUrl, opts.protocol);
    if (isNative) {
      const res = await NativeBridge.fetchModels({ ...opts, baseUrl: cleanBase });
      return { ok: res.ok, models: res.models || [], errorMessage: res.errorMessage };
    }
    const key = opts.tempApiKey?.trim() || (await idbGet<string>('keys', opts.providerId)) || '';
    if (!cleanBase || !key) return { ok: false, models: [], errorMessage: '请填写地址与密钥' };
    try {
      const resp = await fetch(buildModelsEndpoint(cleanBase, opts.protocol), {
        headers:
          opts.protocol === 'anthropic'
            ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' }
            : { Authorization: `Bearer ${key}` }
      });
      if (!resp.ok) return { ok: false, models: [], errorMessage: `HTTP ${resp.status}，请手填模型 ID` };
      const d = await resp.json();
      const models = Array.isArray(d?.data) ? d.data.map((x: { id?: string }) => String(x?.id || '')).filter(Boolean) : [];
      return { ok: true, models };
    } catch {
      return { ok: false, models: [], errorMessage: '无法拉取列表，请直接手动输入模型 ID' };
    }
  },

  async testConnection(opts: {
    providerId: string;
    protocol: ProviderProtocol;
    baseUrl: string;
    modelId: string;
    tempApiKey?: string;
  }): Promise<ConnectionTestResult> {
    const cleanBase = normalizeBaseUrl(opts.baseUrl, opts.protocol);
    if (isNative) return NativeBridge.testConnection({ ...opts, baseUrl: cleanBase });

    const key = opts.tempApiKey?.trim() || (await idbGet<string>('keys', opts.providerId)) || '';
    const endpoint = buildChatEndpoint(cleanBase, opts.protocol);
    const start = Date.now();
    try {
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers:
          opts.protocol === 'anthropic'
            ? { 'Content-Type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' }
            : { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model: opts.modelId.trim(),
          max_tokens: 12,
          messages: [{ role: 'user', content: 'Reply OK' }]
        })
      });
      const latencyMs = Date.now() - start;
      const raw = await resp.text();
      if (!resp.ok) {
        const { humanMessage, nextStepHint } = translateHttpError(resp.status, raw);
        return {
          reachable: true,
          textTestOk: false,
          latencyMs,
          statusCode: resp.status,
          humanMessage,
          nextStepHint,
          diagnosticText: `protocol=${opts.protocol} | endpoint=${endpoint} | status=${resp.status} | latency=${latencyMs}ms`
        };
      }
      return {
        reachable: true,
        textTestOk: true,
        latencyMs,
        statusCode: resp.status,
        humanMessage: `连接与文字对话测试通过 (${latencyMs} ms)`,
        nextStepHint: '配置可用。',
        diagnosticText: `status=${resp.status} | latency=${latencyMs}ms | OK`
      };
    } catch (e) {
      const latencyMs = Date.now() - start;
      const { humanMessage, nextStepHint } = translateHttpError(0, (e as Error).message);
      return {
        reachable: false,
        textTestOk: false,
        latencyMs,
        statusCode: 0,
        humanMessage,
        nextStepHint,
        diagnosticText: `status=0 | error=${(e as Error).message}`
      };
    }
  },

  async startChatStream(opts: {
    requestId: string;
    sessionId: string;
    assistantMsg: ChatMessage;
    userMsg?: ChatMessage;
    providerId: string;
    protocol: ProviderProtocol;
    baseUrl: string;
    modelId: string;
    apiMessages: ApiWireMessage[];
    tools: Array<Record<string, unknown>>;
    systemPrompt: string;
    temperature?: number;
    skipInitialDbInsert?: boolean;
  }): Promise<void> {
    const cleanBase = normalizeBaseUrl(opts.baseUrl, opts.protocol);
    const tools = opts.apiMessages.some((m) => m.imageRelPaths?.length) ? [] : opts.tools;
    if (isNative) {
      await NativeBridge.startChatStream({
        requestId: opts.requestId,
        sessionId: opts.sessionId,
        assistantMsgJson: JSON.stringify(opts.assistantMsg),
        userMsgJson: opts.userMsg ? JSON.stringify(opts.userMsg) : undefined,
        providerId: opts.providerId,
        protocol: opts.protocol,
        baseUrl: cleanBase,
        modelId: opts.modelId,
        apiMessagesJson: JSON.stringify(opts.apiMessages),
        toolsJson: JSON.stringify(tools),
        systemPrompt: opts.systemPrompt,
        temperature:
          opts.temperature !== undefined && isTemperatureSupported(opts.modelId)
            ? opts.temperature
            : undefined,
        skipInitialDbInsert: opts.skipInitialDbInsert
      });
      return;
    }

    // Web 回退流式执行
    if (!opts.skipInitialDbInsert) {
      if (opts.userMsg) await idbPut('messages', opts.userMsg);
      await idbPut('messages', opts.assistantMsg);
    }
    const key = (await idbGet<string>('keys', opts.providerId)) || '';
    const endpoint = buildChatEndpoint(cleanBase, opts.protocol);
    const controller = new AbortController();
    webActiveAborts.set(opts.requestId, controller);
    let timedOut = false;
    const onTimeout = () => { timedOut = true; controller.abort(); };
    let idleTimer = window.setTimeout(onTimeout, 25_000);
    const hardTimer = window.setTimeout(onTimeout, 180_000);
    const resetIdle = () => {
      window.clearTimeout(idleTimer);
      idleTimer = window.setTimeout(onTimeout, 25_000);
    };

    let accContent = opts.assistantMsg.content || '';
    let accReasoning = opts.assistantMsg.reasoning || '';

    (async () => {
      try {
        const resp = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${key}`
          },
          body: JSON.stringify({
            model: opts.modelId.trim(),
            stream: true,
            messages: [
              ...(opts.systemPrompt ? [{ role: 'system', content: opts.systemPrompt }] : []),
              ...opts.apiMessages.map(({ imageRelPaths, ...message }) => imageRelPaths?.length ? {
                ...message,
                content: [...imageRelPaths.map((url) => ({ type: 'image_url', image_url: { url } })), { type: 'text', text: message.content }]
              } : message)
            ],
            ...(tools.length ? { tools } : {})
          }),
          signal: controller.signal
        });
        if (!resp.ok || !resp.body) {
          const raw = await resp.text().catch(() => '');
          const { humanMessage, nextStepHint } = translateHttpError(resp.status, raw);
          webStreamListeners.forEach((fn) =>
            fn({
              requestId: opts.requestId,
              sessionId: opts.sessionId,
              assistantMsgId: opts.assistantMsg.id,
              content: accContent,
              reasoning: accReasoning,
              done: true,
              status: 'error',
              errorText: humanMessage,
              toolProtocolRejected: tools.length > 0 && /tool|function.call/i.test(raw) &&
                /unsupported|not support|not allowed|不支持/i.test(raw)
            })
          );
          return;
        }
        const reader = resp.body.getReader();
        const dec = new TextDecoder();
        let buf = '';
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          const lines = buf.split(/\r?\n/);
          buf = lines.pop() || '';
          for (const line of lines) {
            if (!line.startsWith('data:')) continue;
            const d = line.slice(5).trim();
            if (!d || d === '[DONE]') continue;
            const j = JSON.parse(d);
            const delta = j?.choices?.[0]?.delta;
            if (delta?.reasoning_content) accReasoning += delta.reasoning_content;
            if (delta?.content) accContent += delta.content;
            if (delta?.content || delta?.reasoning_content) resetIdle();
          }
          const split = splitInlineThinkTag(accContent, accReasoning);
          webStreamListeners.forEach((fn) =>
            fn({
              requestId: opts.requestId,
              sessionId: opts.sessionId,
              assistantMsgId: opts.assistantMsg.id,
              content: split.content,
              reasoning: split.reasoning,
              done: false,
              status: 'streaming'
            })
          );
        }
        if (!accContent.trim()) throw new Error('模型没有返回回复');
        const split = splitInlineThinkTag(accContent, accReasoning);
        await idbPut('messages', {
          ...opts.assistantMsg,
          content: split.content,
          reasoning: split.reasoning,
          status: 'done',
          updatedAt: Date.now()
        });
        webStreamListeners.forEach((fn) =>
          fn({
            requestId: opts.requestId,
            sessionId: opts.sessionId,
            assistantMsgId: opts.assistantMsg.id,
            content: split.content,
            reasoning: split.reasoning,
            done: true,
            status: 'done'
          })
        );
      } catch {
        const split = splitInlineThinkTag(accContent, accReasoning);
        webStreamListeners.forEach((fn) =>
          fn({
            requestId: opts.requestId,
            sessionId: opts.sessionId,
            assistantMsgId: opts.assistantMsg.id,
            content: split.content,
            reasoning: split.reasoning,
            done: true,
            status: controller.signal.aborted && !timedOut ? 'interrupted' : 'error',
            errorText: timedOut ? '等待回复超时，请重试' : controller.signal.aborted ? '已停止' : '回复没有完成，请重试'
          })
        );
      } finally {
        window.clearTimeout(idleTimer);
        window.clearTimeout(hardTimer);
        if (webActiveAborts.get(opts.requestId) === controller) webActiveAborts.delete(opts.requestId);
      }
    })();
  },

  async stopChatStream(requestId: string): Promise<void> {
    if (isNative) {
      await NativeBridge.stopChatStream({ requestId });
      return;
    }
    const ctrl = webActiveAborts.get(requestId);
    webActiveAborts.delete(requestId);
    if (ctrl) ctrl.abort();
  },

  async onStreamChunk(cb: (ev: StreamChunkEvent) => void): Promise<() => void> {
    if (isNative) {
      const handle = await NativeBridge.addListener('streamChunk', cb);
      return () => void handle.remove();
    }
    webStreamListeners.add(cb);
    return () => webStreamListeners.delete(cb);
  }
};
