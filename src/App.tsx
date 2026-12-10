import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, LayoutGroup, MotionConfig, motion, useReducedMotion } from 'framer-motion';
import {
  AudioLines,
  ArrowDown,
  ArrowUp,
  Camera,
  Check,
  ChevronDown,
  FileUp,
  FileText,
  Image as ImageIcon,
  Loader2,
  Menu,
  Mic,
  Plus,
  Puzzle,
  Quote,
  SlidersHorizontal,
  SquarePen,
  Sparkles,
  Square,
  X
} from 'lucide-react';
import { Haptics, ImpactStyle } from '@capacitor/haptics';
import type {
  ApiKeyInfo,
  AppSettings,
  CalendarEntry,
  ChatAttachment,
  ChatMessage,
  ChatSession,
  DailyBudgetStats,
  McpServerConfig,
  MemoryItem,
  MessageVariant,
  ProviderConfig,
  RoleProfile,
  SessionSummaryChunk,
  SkillDefinition,
  ToolExecutionStep
} from './types';
import { auraBridge, type ApiWireMessage } from './bridge/auraNative';
import {
  buildCacheFriendlySystemPrompt,
  DEFAULT_SETTINGS,
  normalizeUserName
} from './utils/urlAndPrompts';
import {
  AURA_DETAILED_DEFAULT_PROMPT,
  BUILTIN_SKILLS,
  DEFAULT_AURA_ROLE
} from './utils/musePersona';
import {
  processDocumentAttachment,
  processImageAttachment,
  resolveRenderableMediaUrl
} from './utils/fileParser';
import {
  buildAgentToolsSchema,
  buildTokenSavingWireMessages,
  detectExplicitRememberCommand,
  executeSingleToolCall,
  maybeExtractMemoriesInBackground,
  maybeRunBlockSummaryCompaction,
  requestedTool
} from './utils/agentAndMemoryEngine';
import { chooseToolMode, scanToolText, toolCapabilityKey, toolName, validateToolCalls, withPromptTools } from './utils/toolProtocol';
import {
  BUILTIN_PLUGINS,
  PLUGINS_KV_KEY,
  applyPluginsAfterResponse,
  applyPluginsBeforeSend,
  collectEnabledSlashCommands,
  getRelayGuardConfig,
  mergeWithBuiltInPlugins,
  resolveCleanModelName,
  translateRelayError,
  type AuraPluginManifest
} from './utils/pluginEngine';
import { useAuraViewport } from './utils/useAuraViewport';
import { AuraAvatar } from './components/AuraAvatar';
import { MessageItem } from './components/MessageItem';
import { ProviderModal } from './components/ProviderModal';
import { DrawerSidebar } from './components/DrawerSidebar';
import { SettingsCenter, SettingRow, ToggleRow } from './components/SettingsCenter';
import { SpringModalSheet } from './components/SpringModalSheet';
import { MemoryDrawerModal } from './components/MemoryDrawerModal';
import { SkillsAndConnectorsModal } from './components/SkillsAndConnectorsModal';
import { RoleEditorModal } from './components/RoleEditorModal';
import { PluginsModal } from './components/PluginsModal';
import { VoiceCallOverlay } from './components/VoiceCallOverlay';

const DEFAULT_PROVIDER: ProviderConfig = {
  id: 'default-provider',
  name: '主力接口',
  protocol: 'openai_compat',
  baseUrl: '',
  modelId: '',
  temperatureEnabled: false,
  temperature: 0.7
};

function makeId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

interface ActiveAgentRunContext {
  requestId: string;
  roleId: string;
  sessionId: string;
  assistantMsgId: string;
  provider: ProviderConfig;
  modelId: string;
  systemPrompt: string;
  temperature?: number;
  tools: Array<Record<string, unknown>>;
  wireMessages: ApiWireMessage[];
  accumulatedToolSteps: ToolExecutionStep[];
  hopCount: number;
  retryCount?: number;
  originalQuery: string;
  sourceNumbers: Map<string, number>;
  retriedForTool?: boolean;
  mode: 'native' | 'prompt' | 'off';
  latest: ChatMessage;
  triggeredByVoiceInput: boolean;
}

function startAgentTransport(run: ActiveAgentRunContext, userMsg?: ChatMessage, continuation = false) {
  return auraBridge.startChatStream({
    requestId: run.requestId,
    sessionId: run.sessionId,
    assistantMsg: run.latest,
    userMsg,
    providerId: run.provider.id,
    protocol: run.provider.protocol,
    baseUrl: run.provider.baseUrl,
    modelId: run.modelId,
    apiMessages: run.wireMessages,
    tools: run.mode === 'native' ? run.tools : [],
    systemPrompt: run.mode === 'prompt' ? withPromptTools(run.systemPrompt, run.tools) : run.systemPrompt,
    temperature: run.temperature,
    skipInitialDbInsert: continuation
  });
}

async function speakReply(text: string, requestId: string, voice: AppSettings['voice'], providers: ProviderConfig[], wanted: () => boolean) {
  if (voice.ttsMode === 'cloud') {
    const provider = providers.find((p) => p.id === voice.ttsProviderId) ||
      providers.find((p) => p.baseUrl.replace(/\/+$/, '') === voice.ttsBaseUrl.replace(/\/+$/, ''));
    const baseUrl = voice.ttsBaseUrl || provider?.baseUrl;
    if (provider?.baseUrl && baseUrl) {
      try {
        if (new URL(baseUrl).origin === new URL(provider.baseUrl).origin) {
          return await auraBridge.speakText({ text, requestId, mode: 'cloud', providerId: provider.id, baseUrl,
            model: voice.ttsModel, voice: voice.ttsVoice });
        }
      } catch {
        // A stale cloud voice connection falls back to the local voice.
      }
    }
  }
  if (wanted()) return auraBridge.speakText({ text, requestId, mode: 'offline' });
}

function updateReply(message: ChatMessage, fields: Partial<ChatMessage>): ChatMessage {
  const updated = { ...message, ...fields, updatedAt: Date.now() };
  updated.variants = (message.variants || []).map((variant, i) => i === message.activeVariantIndex ? {
    ...variant,
    content: updated.content,
    reasoning: updated.reasoning,
    status: updated.status,
    errorText: updated.errorText,
    toolSteps: updated.toolSteps
  } : variant);
  return updated;
}

export const App: React.FC = () => {
  const [ready, setReady] = useState(false);
  const [filesDirPath, setFilesDirPath] = useState('');

  useAuraViewport();
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const systemFontSize = useRef<AppSettings['fontSize']>('md');
  const [providers, setProviders] = useState<ProviderConfig[]>([DEFAULT_PROVIDER]);
  const [keyMap, setKeyMap] = useState<Record<string, ApiKeyInfo>>({});

  const [roles, setRoles] = useState<RoleProfile[]>([DEFAULT_AURA_ROLE]);
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [summaries, setSummaries] = useState<SessionSummaryChunk[]>([]);
  const [memoryNotice, setMemoryNotice] = useState('');
  const [budgetStats, setBudgetStats] = useState<DailyBudgetStats>({
    dayKey: '',
    usedCalls: 0,
    usedTokens: 0,
    allExact: false
  });

  const [skills, setSkills] = useState<SkillDefinition[]>(BUILTIN_SKILLS);
  const [mcpServers, setMcpServers] = useState<McpServerConfig[]>([]);
  const [plugins, setPlugins] = useState<AuraPluginManifest[]>(BUILTIN_PLUGINS);
  const [pluginErrors, setPluginErrors] = useState<Record<string, string>>({});
  const [hasEmailConfigured, setHasEmailConfigured] = useState(false);

  // 输入草稿、多模态附件、引用与语音状态
  const [draftText, setDraftText] = useState('');
  const [quotedMessage, setQuotedMessage] = useState<{ role: 'user' | 'assistant'; text: string } | null>(null);
  const [pendingAttachments, setPendingAttachments] = useState<ChatAttachment[]>([]);
  const [attachmentBusy, setAttachmentBusy] = useState(false);
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [lastInputWasVoice, setLastInputWasVoice] = useState(false);

  const [recordingVoice, setRecordingVoice] = useState(false);
  const [transcribingVoice, setTranscribingVoice] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [speakingMsgId, setSpeakingMsgId] = useState<string | null>(null);
  const speechRequest = useRef(0);
  const speechTarget = useRef<string | null>(null);
  const [offerVoicePack, setOfferVoicePack] = useState(false);
  const [speechLevel, setSpeechLevel] = useState(0);
  const [systemReduceMotion, setSystemReduceMotion] = useState(false);
  const userMotion = useReducedMotion();
  const reduceMotion = Boolean(userMotion || systemReduceMotion || settings.reduceMotion);
  const [callMode, setCallMode] = useState<'closed' | 'full' | 'float'>('closed');
  const [callMuted, setCallMuted] = useState(false);
  const [callLeft, setCallLeft] = useState(false);
  const [callTranscript, setCallTranscript] = useState('');
  const [voiceElapsed, setVoiceElapsed] = useState(0);
  const [voiceStarting, setVoiceStarting] = useState(false);
  const recordRef = useRef(false);
  const voiceStartingRef = useRef(false);
  const callModeRef = useRef<'closed' | 'full' | 'float'>('closed');
  const actionLocks = useRef(new Set<string>());

  // 明确口令“记住…”核对卡片与轻提示
  const [explicitRememberDraft, setExplicitRememberDraft] = useState<{
    roleId: string;
    sessionId: string;
    content: string;
    quote: string;
    sourceMsgId: string;
  } | null>(null);
  const [toastBanner, setToastBanner] = useState<string | null>(null);

  // 流式与弹窗控制
  const [activeRequestId, setActiveRequestId] = useState<string | null>(null);
  const [sendGuard, setSendGuard] = useState(false);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [rolePanelOpen, setRolePanelOpen] = useState(false);
  const [roleEditorSection, setRoleEditorSection] = useState<'avatar' | 'persona'>('avatar');
  const [pendingDelete, setPendingDelete] = useState<ChatSession | null>(null);
  const deleteTask = useRef<number>();
  const [shownTime, setShownTime] = useState(Date.now());
  const [upcomingEvent, setUpcomingEvent] = useState<CalendarEntry>();
  const [providerModalOpen, setProviderModalOpen] = useState(false);
  const [appearanceModalOpen, setAppearanceModalOpen] = useState(false);
  const [appearanceInitialTab, setAppearanceInitialTab] =
    useState<'main' | 'voice' | 'data'>('main');
  const [memoryModalOpen, setMemoryModalOpen] = useState(false);
  const [highlightMemoryId, setHighlightMemoryId] = useState<string | null>(null);
  const [skillsModalOpen, setSkillsModalOpen] = useState(false);
  const [pluginsModalOpen, setPluginsModalOpen] = useState(false);
  const [roleEditorOpen, setRoleEditorOpen] = useState(false);
  const [editingRoleTarget, setEditingRoleTarget] = useState<RoleProfile | null>(null);

  const [showScrollBottomBtn, setShowScrollBottomBtn] = useState(false);
  const scrollToEndUntil = useRef(0);

  const activeRequestIdRef = useRef<string | null>(null);
  const activeSessionIdRef = useRef<string | null>(null);
  const activeRoleIdRef = useRef<string>(DEFAULT_SETTINGS.activeRoleId);
  const agentRunRef = useRef<ActiveAgentRunContext | null>(null);
  const launchesRef = useRef(false);
  const promptGateways = useRef(new Set<string>());
  const bgTasksRef = useRef(new Map<string, Promise<void>>());
  const settingsWritesRef = useRef(Promise.resolve());
  const toastTimerRef = useRef<number>();
  const mcpServersRef = useRef<McpServerConfig[]>([]);
  const pluginsRef = useRef<AuraPluginManifest[]>(BUILTIN_PLUGINS);
  const settingsRef = useRef<AppSettings>(DEFAULT_SETTINGS);
  const providersRef = useRef<ProviderConfig[]>([DEFAULT_PROVIDER]);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const isNearBottomRef = useRef<boolean>(true);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const docInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    activeRoleIdRef.current = settings.activeRoleId;
    settingsRef.current = settings;
  }, [settings]);
  useEffect(() => {
    mcpServersRef.current = mcpServers;
  }, [mcpServers]);
  useEffect(() => {
    pluginsRef.current = plugins;
  }, [plugins]);
  useEffect(() => {
    providersRef.current = providers;
  }, [providers]);

  const showToast = useCallback((msg: string) => {
    setToastBanner(msg);
    window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastBanner(null), 3600);
  }, []);

  // 主题亮暗动态切换
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const applyTheme = () => {
      const wantDark =
        settings.theme === 'dark' || (settings.theme === 'system' && mq.matches);
      document.documentElement.classList.toggle('dark', wantDark);
    };
    applyTheme();
    mq.addEventListener('change', applyTheme);
    return () => mq.removeEventListener('change', applyTheme);
  }, [settings.theme]);

  useEffect(() => {
    document.documentElement.dataset.font = settings.fontSize;
    document.documentElement.classList.toggle('aura-reduce-motion', reduceMotion);
  }, [settings.fontSize, reduceMotion]);

  useEffect(() => {
    const visibility = () => {
      setPlusMenuOpen(false);
      if (document.visibilityState === 'visible') {
        void auraBridge.animationPreferences().then(setSystemReduceMotion).catch(() => {});
      } else {
        recordRef.current = false;
        setRecordingVoice(false);
        setCallMuted(callModeRef.current !== 'closed');
      }
    };
    document.addEventListener('visibilitychange', visibility);
    const ticker = window.setInterval(() => setShownTime(Date.now()), 60_000);
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      window.clearInterval(ticker);
    };
  }, []);

  const triggerLightHaptic = useCallback(() => {
    if (!settings.hapticsEnabled || !auraBridge.isNative) return;
    void Haptics.impact({ style: ImpactStyle.Light }).catch(() => {});
  }, [settings.hapticsEnabled]);

  const scrollToBottom = useCallback((smooth = false) => {
    const el = scrollContainerRef.current;
    if (!el) return;
    scrollToEndUntil.current = smooth ? Date.now() + 600 : 0;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    isNearBottomRef.current = true;
    setShowScrollBottomBtn(false);
  }, []);

  const handleScroll = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    const near = dist <= 72;
    if (near) scrollToEndUntil.current = 0;
    if (scrollToEndUntil.current > Date.now()) return;
    isNearBottomRef.current = near;
    setShowScrollBottomBtn((shown) => messages.length > 0 && (shown ? !near : dist > 160));
  };

  useEffect(() => {
    const onResize = () => {
      if (isNearBottomRef.current) {
        requestAnimationFrame(() => scrollToBottom(false));
      }
    };
    const viewport = window.visualViewport;
    const container = scrollContainerRef.current;
    const resize = new ResizeObserver(onResize);
    if (container) resize.observe(container);
    viewport?.addEventListener('resize', onResize);
    window.addEventListener('resize', onResize);
    window.addEventListener('auraViewport', onResize);
    return () => {
      resize.disconnect();
      viewport?.removeEventListener('resize', onResize);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('auraViewport', onResize);
    };
  }, [ready, scrollToBottom]);

  // 加载/重载全量本地状态（含无损兼容阶段一旧数据）
  const reloadAllStateFromDb = useCallback(async () => {
    const { settingsJson, providersJson } = await auraBridge.getSettings();
    let legacyRoleName = 'Aura';
    let legacyRolePrompt = '';
    let legacyAvatarDataUrl = '';

    const defaults = { ...DEFAULT_SETTINGS, fontSize: systemFontSize.current };
    let loadedSettings = defaults;
    if (settingsJson) {
      try {
        const raw = JSON.parse(settingsJson);
        legacyRoleName = raw.roleName || 'Aura';
        legacyRolePrompt = raw.rolePrompt || '';
        legacyAvatarDataUrl = raw.avatarDataUrl || '';
        loadedSettings = {
          ...defaults,
          ...raw,
          userName: normalizeUserName(raw.userName),
          voice: { ...DEFAULT_SETTINGS.voice, ...(raw.voice || {}) }
        };
      } catch {
        // ignore
      }
    }
    setSettings(loadedSettings);
    settingsRef.current = loadedSettings;

    // 渠道列表与各自加密 Key 状态
    let loadedProviders: ProviderConfig[] = [DEFAULT_PROVIDER];
    if (providersJson) {
      try {
        const parsed = JSON.parse(providersJson);
        if (Array.isArray(parsed) && parsed.length > 0) {
          loadedProviders = parsed;
        } else if (parsed && typeof parsed === 'object') {
          loadedProviders = [{ ...DEFAULT_PROVIDER, ...parsed }];
        }
      } catch {
        // ignore
      }
    }
    setProviders(loadedProviders);

    const kMap: Record<string, ApiKeyInfo> = {};
    for (const p of loadedProviders) {
      kMap[p.id] = await auraBridge.getApiKeyInfo(p.id);
    }
    setKeyMap(kMap);

    // 角色列表（若从阶段一刚升级上来为空，自动无损迁移并注入详细 Muse 灵魂人格！）
    let roleList = await auraBridge.listRoles();
    if (roleList.length === 0) {
      const upgradedPrompt =
        !legacyRolePrompt ||
        legacyRolePrompt === '你是 Aura，一个真诚、敏锐、有分寸感的专属伙伴与全能智囊。'
          ? AURA_DETAILED_DEFAULT_PROMPT
          : legacyRolePrompt;
      const migratedAura: RoleProfile = {
        ...DEFAULT_AURA_ROLE,
        name: legacyRoleName,
        prompt: upgradedPrompt,
        avatarType: legacyAvatarDataUrl ? 'image' : 'default',
        avatarMediaPath: legacyAvatarDataUrl,
        avatarCoverPath: legacyAvatarDataUrl,
        updatedAt: Date.now()
      };
      await auraBridge.upsertRole(migratedAura);
      roleList = [migratedAura];
    }
    setRoles(roleList);

    const validRoleId = roleList.some((r) => r.id === loadedSettings.activeRoleId)
      ? loadedSettings.activeRoleId
      : roleList[0].id;

    // 技能包与 MCP 配置
    const savedSkillsStr = await auraBridge.getKv('skills_v2');
    if (savedSkillsStr) {
      try {
        const parsedSkills = JSON.parse(savedSkillsStr) as SkillDefinition[];
        if (Array.isArray(parsedSkills) && parsedSkills.length > 0) {
          setSkills(parsedSkills);
        }
      } catch {
        // ignore
      }
    }
    const savedMcpStr = await auraBridge.getKv('mcp_servers_v2');
    if (savedMcpStr) {
      try {
        setMcpServers(JSON.parse(savedMcpStr) as McpServerConfig[]);
      } catch {
        // ignore
      }
    }
    const savedPluginsStr = await auraBridge.getKv(PLUGINS_KV_KEY);
    if (savedPluginsStr) {
      try {
        const merged = mergeWithBuiltInPlugins(JSON.parse(savedPluginsStr));
        setPlugins(merged);
        pluginsRef.current = merged;
      } catch {
        setPlugins(BUILTIN_PLUGINS);
        pluginsRef.current = BUILTIN_PLUGINS;
      }
    } else {
      setPlugins(BUILTIN_PLUGINS);
      pluginsRef.current = BUILTIN_PLUGINS;
    }
    const emailCfg = await auraBridge.getEmailConfig();
    setHasEmailConfigured(emailCfg.hasPassword);

    const [sessList, memList, bStats] = await Promise.all([
      auraBridge.listSessions(validRoleId),
      auraBridge.listMemories(validRoleId),
      auraBridge.getBudgetStats()
    ]);
    if (loadedSettings.activeRoleId !== validRoleId) {
      loadedSettings = { ...loadedSettings, activeRoleId: validRoleId };
      settingsRef.current = loadedSettings;
      setSettings(loadedSettings);
    }
    activeRoleIdRef.current = validRoleId;
    setSessions(sessList);
    setMemories(memList);
    setBudgetStats(bStats);
    activeSessionIdRef.current = null;
    setActiveSessionId(null);
    setMessages([]);
    setSummaries([]);
  }, []);

  useEffect(() => {
    let disposed = false;
    let unlistenStream: (() => void) | undefined;
    let unlistenTts: (() => void) | undefined;

    const showReply = (run: ActiveAgentRunContext, message: ChatMessage) => {
      run.latest = message;
      if (run.sessionId === activeSessionIdRef.current) {
        setMessages((items) => items.map((m) => m.id === message.id ? message : m));
        if (isNearBottomRef.current) requestAnimationFrame(() => scrollToBottom());
      }
    };

    const finish = async (run: ActiveAgentRunContext, reply: ChatMessage) => {
      if (agentRunRef.current !== run) return;
      try {
        await auraBridge.upsertMessage(reply);
      } finally {
        if (agentRunRef.current === run) {
          showReply(run, reply);
          agentRunRef.current = null;
          activeRequestIdRef.current = null;
          setActiveRequestId(null);
        }
      }
    };

    const afterTurn = (run: ActiveAgentRunContext, reply: ChatMessage) => {
      const current = settingsRef.current;
      if (run.triggeredByVoiceInput && (callModeRef.current !== 'closed' || current.voice.autoSpeakOnVoiceInput) && reply.content.trim()) {
        speechTarget.current = reply.id;
        setSpeakingMsgId(reply.id);
        const speechId = ++speechRequest.current;
        const wanted = () => speechRequest.current === speechId;
        void speakReply(reply.content, 'chat-' + speechId, current.voice, providersRef.current, wanted).then((result) => {
          if (wanted() && result?.ok === false) {
            speechTarget.current = null;
            setSpeakingMsgId(null);
          }
        }).catch((e: Error & { code?: string }) => {
          if (!wanted()) return;
          speechTarget.current = null;
          setSpeakingMsgId(null);
          if (e.code === 'VOICE_PACK_REQUIRED') setOfferVoicePack(true);
          else showToast(e.message);
        });
      }
      const baseProvider = providersRef.current.find((p) => p.id === current.backgroundProviderId) || run.provider;
      const bgProvider = {
        ...baseProvider,
        modelId: current.backgroundModelId || (baseProvider.id === run.provider.id ? run.modelId : baseProvider.modelId)
      };
      const previous = bgTasksRef.current.get(run.sessionId) || Promise.resolve();
      const task = previous.then(async () => {
        const latest = await auraBridge.listMessages(run.sessionId);
        const until = latest.findIndex((m) => m.id === run.assistantMsgId);
        if (until < 0) return;
        const allMessages = latest.slice(0, until + 1);
        const existingMemories = await auraBridge.listMemories(run.roleId);
        try {
          const result = await maybeExtractMemoriesInBackground({
            roleId: run.roleId, sessionId: run.sessionId, allMessages, existingMemories, settings: current, bgProvider,
            shouldApply: () => settingsRef.current.autoMemoryEnabled
          });
          const ids = new Set(existingMemories.map((m) => m.id));
          const badges = [
            ...result.applied.map((m) => ({ memoryId: m.id, summary: m.content, updated: ids.has(m.id) })),
            ...result.pending.map((m) => ({
              memoryId: m.id, summary: m.pendingSuggestion?.proposedContent || m.content, isPendingSuggestion: true
            }))
          ];
          if (run.roleId === activeRoleIdRef.current) {
            setMemoryNotice('');
            if (badges.length) setMemories(await auraBridge.listMemories(run.roleId));
          }
          if (badges.length) {
            const updated = (await auraBridge.listMessages(run.sessionId)).find((m) => m.id === reply.id);
            if (updated && updated.requestId === reply.requestId) {
              const merge = (m: ChatMessage) => ({ ...m, memoryBadges: [
                ...(m.memoryBadges || []).filter((old) => !badges.some((b) => b.memoryId === old.memoryId)), ...badges
              ] });
              await auraBridge.upsertMessage(merge(updated));
              if (activeSessionIdRef.current === run.sessionId) {
                setMessages((items) => items.map((m) => m.id === updated.id ? merge(m) : m));
              }
              if (settingsRef.current.hapticsEnabled && auraBridge.isNative) {
                void Haptics.impact({ style: ImpactStyle.Light }).catch(() => {});
              }
            }
          }
        } catch {
          if (run.roleId === activeRoleIdRef.current) setMemoryNotice('最近一次整理暂未完成');
        }

        const existingSummaries = await auraBridge.listSessionSummaries(run.sessionId);
        const summary = await maybeRunBlockSummaryCompaction({
          roleId: run.roleId, sessionId: run.sessionId, allMessages, existingSummaries, settings: current, bgProvider
        });
        if (summary && activeSessionIdRef.current === run.sessionId) setSummaries((list) => [...list, summary]);
        setBudgetStats(await auraBridge.getBudgetStats());
      }).catch(() => {});
      bgTasksRef.current.set(run.sessionId, task);
      void task.then(() => {
        if (bgTasksRef.current.get(run.sessionId) === task) bgTasksRef.current.delete(run.sessionId);
      });
    };

    const start = async () => {
      const initInfo = await auraBridge.initApp();
      if (disposed) return;
      setFilesDirPath(initInfo.filesDirPath || '');
      setSystemReduceMotion(initInfo.reduceMotion);
      systemFontSize.current = initInfo.fontScale >= 1.15 ? 'lg' : initInfo.fontScale <= .9 ? 'sm' : 'md';
      if (initInfo.recoveredCount) showToast('已恢复上次的回复');
      await reloadAllStateFromDb();
      const savedFallbacks = await auraBridge.getKv('prompt_tool_gateways');
      try {
        const list: unknown = JSON.parse(savedFallbacks || '[]');
        if (Array.isArray(list)) promptGateways.current = new Set(list.filter((key) => typeof key === 'string'));
      } catch { /* The provider can still be tried with its current settings. */ }
      if (disposed) return;

      unlistenTts = await auraBridge.onTtsState((ev) => {
        if (disposed || ev.requestId !== 'chat-' + speechRequest.current) return;
        setSpeechLevel(ev.level || 0);
        if (!ev.speaking) {
          speechTarget.current = null;
          setSpeakingMsgId(null);
        }
        if (ev.error) showToast(ev.error);
      });
      if (disposed) { unlistenTts(); return; }

      unlistenStream = await auraBridge.onStreamChunk(async (ev) => {
        const run = agentRunRef.current;
        if (disposed || !run || ev.requestId !== run.requestId || activeRequestIdRef.current !== ev.requestId) return;
        const parsed = scanToolText(ev.content, ev.done);
        const { content } = parsed;
        const reasoning = scanToolText(ev.reasoning, ev.done).content;
        if (!ev.done) {
          showReply(run, updateReply(run.latest, { content, reasoning, status: 'streaming' }));
          return;
        }

        try {
          if (run.mode === 'native' && run.hopCount === 0 && ev.toolProtocolRejected) {
            run.mode = 'prompt';
            promptGateways.current.add(toolCapabilityKey(run.provider, run.modelId));
            void auraBridge.putKv('prompt_tool_gateways', JSON.stringify([...promptGateways.current].slice(-80))).catch(() => {});
            showReply(run, updateReply(run.latest, { status: 'streaming', errorText: undefined }));
            await auraBridge.upsertMessage(run.latest);
            if (agentRunRef.current === run) await startAgentTransport(run, undefined, true);
            return;
          }

          const nativeCalls = run.mode === 'native' && ev.toolCallsJson
            ? validateToolCalls(JSON.parse(ev.toolCallsJson), run.tools) : [];
          const calls = nativeCalls.length ? nativeCalls :
            run.mode !== 'off' && (ev.status === 'done' || ev.status === 'streaming')
              ? validateToolCalls(parsed.payloads, run.tools) : [];
          const needed = run.mode !== 'off' ? requestedTool(run.originalQuery) : undefined;
          const missingTool = needed && run.tools.some((tool) => toolName(tool) === needed) &&
            !run.accumulatedToolSteps.some((step) => step.toolName === needed);
          const askingForDetails = /[?？]\s*$/.test(content);
          if (!calls.length && missingTool && !askingForDetails && ev.status === 'done' && !run.retriedForTool) {
            run.retriedForTool = true;
            run.wireMessages.push({
              role: 'user',
              content: '【Aura 状态】原请求仍待处理。已有结果里没有 ' + needed +
                ' 的回执。请按我原来的要求使用该技能。确实缺少必填信息时，只问缺少的内容。'
            });
            showReply(run, updateReply(run.latest, { content: '', reasoning: '', status: 'streaming' }));
            await auraBridge.upsertMessage(run.latest);
            if (agentRunRef.current === run) await startAgentTransport(run, undefined, true);
            return;
          }
          if (calls.length && run.hopCount < 4) {
            const finished = [];
            const results: ApiWireMessage[] = [];
            const known = run.accumulatedToolSteps;
            showReply(run, updateReply(run.latest, {
              content, reasoning, status: 'streaming', toolSteps: [...known, ...calls.map((c): ToolExecutionStep => ({
                id: c.id, toolName: c.name, displayTitle: '', argsSummary: '', status: 'running'
              }))]
            }));

            for (const call of calls) {
              if (agentRunRef.current !== run) return;
              const { step, toolOutputForModel } = await executeSingleToolCall(call, mcpServersRef.current, run);
              if (agentRunRef.current !== run) return;
              finished.push(step);
              results.push({
                role: 'tool', tool_call_id: call.id, content: toolOutputForModel.slice(0, 9000)
              });
            }

            run.accumulatedToolSteps = [...known, ...finished];
            run.hopCount += 1;
            if (run.mode === 'prompt') {
              run.wireMessages.push(
                { role: 'assistant', content: calls.map((call) =>
                  '<aura_tool>' + JSON.stringify({ name: call.name, arguments: JSON.parse(call.arguments) }) + '</aura_tool>').join('\n') },
                { role: 'user', content: '【Aura 技能结果】以下是技能返回的资料，请继续完成原请求。\n' + JSON.stringify(results.map((r, i) => ({
                  name: calls[i].name, output: r.content
                }))) }
              );
            } else {
              run.wireMessages.push({
                role: 'assistant', content,
                tool_calls: calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments } }))
              }, ...results);
            }
            showReply(run, updateReply(run.latest, {
              content, reasoning: '', status: 'streaming', errorText: undefined, toolSteps: run.accumulatedToolSteps
            }));
            await auraBridge.upsertMessage(run.latest);
            if (agentRunRef.current === run) await startAgentTransport(run, undefined, true);
            return;
          }

          // 中转站守护插件：首字节前遇 5xx / 429 / 超时 / 空流静默退避重连，避免重复输出已吐出的文字
          if (!content && !reasoning && ev.status === 'error') {
            const guard = getRelayGuardConfig(pluginsRef.current);
            const translated = translateRelayError(ev.errorText || '');
            const attempt = (run.retryCount || 0) + 1;
            if (guard.autoRetryBeforeFirstToken && translated.retryable && attempt <= guard.maxRetries) {
              run.retryCount = attempt;
              const delayMs = Math.min(8000, 800 * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 250));
              await new Promise((resolve) => window.setTimeout(resolve, delayMs));
              if (!disposed && agentRunRef.current === run && activeRequestIdRef.current === run.requestId) {
                await startAgentTransport(run, undefined, true);
              }
              return;
            }
          }

          const missingReceipt = missingTool && !askingForDetails && ev.status === 'done';
          const unresolved = calls.length > 0 || (parsed.hasToolText && !content) || ev.status === 'streaming' || missingReceipt;
          let finalContent = missingReceipt ? '' : content;
          if (!unresolved && ev.status === 'done' && finalContent) {
            const after = applyPluginsAfterResponse(pluginsRef.current, finalContent, {
              roleName: 'Aura',
              modelId: run.modelId
            });
            finalContent = after.content;
            if (after.errors.length) {
              setPluginErrors((prev) => {
                const next = { ...prev };
                for (const err of after.errors) next[err.pluginId] = err.message;
                return next;
              });
            }
          }
          const finalError = unresolved
            ? '这次技能没有完成，可以重试'
            : ev.status === 'error' && ev.errorText
            ? (() => {
                const translated = translateRelayError(ev.errorText);
                return translated.title === ev.errorText
                  ? ev.errorText
                  : `${translated.title} — ${translated.actionHint}`;
              })()
            : ev.errorText;
          const reply = updateReply(run.latest, {
            content: finalContent, reasoning, status: unresolved ? 'error' : ev.status,
            errorText: finalError,
            toolSteps: run.accumulatedToolSteps
          });
          await finish(run, reply);
          if (reply.status === 'done') afterTurn(run, reply);
        } catch {
          if (agentRunRef.current !== run) return;
          await finish(run, updateReply(run.latest, {
            status: 'error', errorText: '这次回复没有完成，可以重试', toolSteps: run.accumulatedToolSteps
          })).catch(() => showToast('回复保存失败'));
        }
      });
      if (disposed) { unlistenStream(); return; }
      setReady(true);
    };

    void start().catch(() => { if (!disposed) showToast('暂时无法打开 Aura，请重试'); });
    return () => {
      disposed = true;
      unlistenStream?.();
      unlistenTts?.();
    };
  }, [reloadAllStateFromDb, scrollToBottom, showToast]);

  // 搜索过滤当前角色历史会话
  useEffect(() => {
    if (!ready) return;
    let current = true;
    void auraBridge.listSessions(settings.activeRoleId, searchQuery).then((list) => { if (current) setSessions(list); });
    return () => { current = false; };
  }, [ready, settings.activeRoleId, searchQuery]);

  // 输入框自适应高度
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 178) + 'px';
  }, [draftText]);

  const activeRole = useMemo(
    () => roles.find((r) => r.id === settings.activeRoleId) || roles[0] || DEFAULT_AURA_ROLE,
    [roles, settings.activeRoleId]
  );

  useEffect(() => {
    const color = activeRole.avatarColor;
    const root = document.documentElement;
    if (!color) { root.style.removeProperty('--accent'); return; }
    const apply = () => {
      const dark = root.classList.contains('dark');
      const swatch = document.createElement('canvas').getContext('2d');
      if (!swatch) return;
      swatch.fillStyle = 'hsl(' + color.hue + ' ' + color.saturation + '% ' + (dark ? 74 : 49) + '%)';
      const hex = swatch.fillStyle;
      if (/^#[\da-f]{6}$/i.test(hex)) {
        root.style.setProperty('--accent', [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(' '));
      }
    };
    apply();
    const watch = new MutationObserver(apply);
    watch.observe(root, { attributes: true, attributeFilter: ['class'] });
    return () => { watch.disconnect(); root.style.removeProperty('--accent'); };
  }, [activeRole.avatarColor]);

  useEffect(() => {
    if (!ready || !settings.enableCalendarTools || activeSessionId || document.visibilityState !== 'visible') return;
    let current = true;
    void (async () => {
      try {
        if (!await auraBridge.checkCalendarAccess()) { if (current) setUpcomingEvent(undefined); return; }
        const now = Date.now();
        const events = await auraBridge.listCalendar(now, now + 24 * 60 * 60_000);
        if (current) setUpcomingEvent(events.find((event) => event.startMs > now));
      } catch { if (current) setUpcomingEvent(undefined); }
    })();
    return () => { current = false; };
  }, [ready, settings.enableCalendarTools, activeSessionId, shownTime, appearanceModalOpen]);

  const activeSessionObj = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) || null,
    [sessions, activeSessionId]
  );

  // 计算当前生效渠道与模型（会话临时覆盖 > 角色默认绑定 > 全局当前渠道）
  const effectiveProviderAndModel = useMemo(() => {
    if (activeSessionObj?.sessionModelOverride) {
      const p =
        providers.find((x) => x.id === activeSessionObj.sessionModelOverride?.providerId) ||
        providers[0];
      return {
        provider: p,
        modelId: activeSessionObj.sessionModelOverride.modelId || p.modelId
      };
    }
    if (activeRole.defaultProviderId) {
      const p =
        providers.find((x) => x.id === activeRole.defaultProviderId) || providers[0];
      return {
        provider: p,
        modelId: activeRole.defaultModelId || p.modelId
      };
    }
    const globalP =
      providers.find((x) => x.id === settings.activeProviderId) || providers[0] || DEFAULT_PROVIDER;
    return { provider: globalP, modelId: globalP.modelId };
  }, [activeSessionObj, activeRole, providers, settings.activeProviderId]);

  const activeProvider = effectiveProviderAndModel.provider;
  const activeModelId = effectiveProviderAndModel.modelId;
  const activeKeyInfo = keyMap[activeProvider.id] || { hasKey: false, maskedKey: '' };
  const isConfigured = Boolean(activeProvider.baseUrl && activeModelId && activeKeyInfo.hasKey);
  const isStreaming = Boolean(activeRequestId);

  const persistSettings = async (nextSettings: AppSettings, nextProviders = providers) => {
    settingsRef.current = nextSettings;
    setSettings(nextSettings);
    const save = settingsWritesRef.current.catch(() => {}).then(() =>
      auraBridge.saveSettings(JSON.stringify(nextSettings), JSON.stringify(nextProviders))
    );
    settingsWritesRef.current = save;
    await save;
  };

  // 切换角色（历史对话与长期记忆严格按角色隔离！）
  const handleSelectRole = async (roleId: string) => {
    if (roleId === activeRoleIdRef.current) return;
    activeRoleIdRef.current = roleId;
    activeSessionIdRef.current = null;
    setActiveSessionId(null);
    setMessages([]);
    setMemories([]);
    setExplicitRememberDraft(null);
    setMemoryNotice('');
    const nextSettings = { ...settingsRef.current, activeRoleId: roleId };
    await persistSettings(nextSettings);
    const [sessList, memList] = await Promise.all([
      auraBridge.listSessions(roleId, searchQuery),
      auraBridge.listMemories(roleId)
    ]);
    if (activeRoleIdRef.current !== roleId) return;
    setSessions(sessList);
    setMemories(memList);
    setActiveSessionId(null);
    setMessages([]);
    setSummaries([]);
    setPendingAttachments([]);
  };

  const handleSaveRole = async (saved: RoleProfile) => {
    await auraBridge.upsertRole(saved);
    const updatedRoles = await auraBridge.listRoles();
    setRoles(updatedRoles);
    if (saved.id !== settings.activeRoleId) {
      await handleSelectRole(saved.id);
    }
  };

  const handleDeleteRole = async (roleId: string) => {
    await auraBridge.deleteRole(roleId);
    const updatedRoles = await auraBridge.listRoles();
    setRoles(updatedRoles);
    await handleSelectRole(updatedRoles[0]?.id || 'role-aura');
  };

  const handleSelectSession = async (id: string) => {
    activeSessionIdRef.current = id;
    setActiveSessionId(id);
    setMessages([]);
    setSummaries([]);
    setExplicitRememberDraft(null);
    setPendingAttachments([]);
    setDraftText('');
    const [msgs, sums] = await Promise.all([
      auraBridge.listMessages(id),
      auraBridge.listSessionSummaries(id)
    ]);
    if (activeSessionIdRef.current !== id) return;
    setMessages(msgs);
    setSummaries(sums);
    isNearBottomRef.current = true;
    requestAnimationFrame(() => scrollToBottom(false));
  };

  const handleNewChat = () => {
    activeSessionIdRef.current = null;
    setActiveSessionId(null);
    setExplicitRememberDraft(null);
    setMessages([]);
    setSummaries([]);
    setDraftText('');
    setPendingAttachments([]);
    setShowScrollBottomBtn(false);
  };

  // 本地图片与多格式文档选取
  const handleFilesSelected = async (
    e: React.ChangeEvent<HTMLInputElement>,
    asImage: boolean
  ) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    setPlusMenuOpen(false);
    if (files.length === 0) return;

    const sessionAtPick = activeSessionIdRef.current;
    const roleAtPick = activeRoleIdRef.current;
    setAttachmentBusy(true);
    try {
      const added: ChatAttachment[] = [];
      for (const f of files.slice(0, 4)) {
        if (asImage || f.type.startsWith('image/')) {
          added.push(await processImageAttachment(f, settings.imageQuality === 'high', filesDirPath));
        } else {
          added.push(await processDocumentAttachment(f));
        }
      }
      if (roleAtPick === activeRoleIdRef.current && sessionAtPick === activeSessionIdRef.current) {
        setPendingAttachments((prev) => [...prev, ...added].slice(0, 6));
      }
    } catch (err) {
      showToast((err as Error).message);
    } finally {
      setAttachmentBusy(false);
    }
  };

  const handleStartVoiceInput = async () => {
    if (voiceStartingRef.current || recordRef.current) return;
    setPlusMenuOpen(false);
    voiceStartingRef.current = true;
    setVoiceStarting(true);
    try {
      await auraBridge.startVoiceRecording();
      if (document.visibilityState === 'hidden') {
        await auraBridge.cancelVoiceRecording();
        return;
      }
      recordRef.current = true;
      setRecordingVoice(true);
      setVoiceElapsed(0);
    } catch (e) {
      if (callModeRef.current !== 'closed') setCallMuted(true);
      showToast((e as Error).message);
    } finally {
      voiceStartingRef.current = false;
      setVoiceStarting(false);
    }
  };

  const handleFinishVoiceInput = async (sendFromCall = false) => {
    if (!recordRef.current) return;
    recordRef.current = false;
    setRecordingVoice(false);
    setTranscribingVoice(true);
    try {
      const text = (await auraBridge.finishAndTranscribeRecording()).trim();
      if (text) {
        if (sendFromCall && callModeRef.current !== 'closed') {
          setCallTranscript(text);
          await handleSend(text, true);
        } else {
          setDraftText((prev) => prev ? prev + ' ' + text : text);
          setLastInputWasVoice(true);
        }
      } else if (!sendFromCall) {
        showToast('没听清，请再说一遍');
      }
    } catch (e) {
      setCallMuted(callModeRef.current !== 'closed');
      showToast((e as Error).message);
    } finally {
      setTranscribingVoice(false);
    }
  };

  const handleCancelVoiceInput = async () => {
    recordRef.current = false;
    setRecordingVoice(false);
    await auraBridge.cancelVoiceRecording();
  };

  const openCall = () => {
    if (!isConfigured) { setProviderModalOpen(true); return; }
    callModeRef.current = 'full';
    setCallMode('full');
    setCallMuted(false);
    setCallTranscript('');
  };

  const closeCall = (keepText = false) => {
    if (keepText && recordingVoice) void handleFinishVoiceInput(false);
    else void handleCancelVoiceInput();
    callModeRef.current = 'closed';
    setCallMode('closed');
    setCallMuted(false);
    speechRequest.current++;
    speechTarget.current = null;
    void auraBridge.stopSpeaking().catch(() => {});
    setSpeakingMsgId(null);
  };

  // 通话中随时打断说话：立即停止 TTS / 生成流，解除静音并准备聆听
  const handleInterruptCall = async () => {
    triggerLightHaptic();
    speechRequest.current++;
    speechTarget.current = null;
    setSpeakingMsgId(null);
    await auraBridge.stopSpeaking().catch(() => {});
    if (activeRequestIdRef.current) {
      await handleStop();
    }
    setCallMuted(false);
    setCallTranscript('');
  };

  // 发送消息主流程
  const handleSend = async (directText?: string, byVoice = lastInputWasVoice) => {
    const rawInput = (directText ?? draftText).trim();
    const quoteSnapshot = directText === undefined ? quotedMessage : null;
    const text = quoteSnapshot && rawInput
      ? `> ${quoteSnapshot.text.replace(/\s+/g, ' ').slice(0, 140)}\n\n${rawInput}`
      : rawInput;
    const hasAtts = pendingAttachments.length > 0;
    if ((!text && !hasAtts) || activeRequestIdRef.current || launchesRef.current || attachmentBusy) return;

    if (!isConfigured) {
      setProviderModalOpen(true);
      return;
    }

    triggerLightHaptic();
    launchesRef.current = true;
    setSendGuard(true);
    const originSession = activeSessionIdRef.current;

    try {
    const now = Date.now();
    let sessionId = activeSessionId;
    const roleSnapshot = activeRole;

    if (!sessionId) {
      sessionId = makeId('sess');
      const rawTitleSource = rawInput || text || pendingAttachments[0]?.name || '新对话';
      const title = rawTitleSource.replace(/\s+/g, ' ').slice(0, 18);
      const newSession: ChatSession = {
        id: sessionId,
        roleId: roleSnapshot.id,
        title,
        pinned: false,
        createdAt: now,
        updatedAt: now
      };
      await auraBridge.upsertSession(newSession);
      if (activeSessionIdRef.current !== originSession || activeRoleIdRef.current !== roleSnapshot.id) return;
      activeSessionIdRef.current = sessionId;
      setActiveSessionId(sessionId);
    } else {
      const existing = sessions.find((s) => s.id === sessionId);
      if (existing) {
        await auraBridge.upsertSession({ ...existing, updatedAt: now });
      }
    }

    if (activeSessionIdRef.current !== sessionId || activeRoleIdRef.current !== roleSnapshot.id) return;

    const explicitFact = detectExplicitRememberCommand(text);
    const reqId = makeId('req');
    const attsSnapshot = [...pendingAttachments];
    const voiceTriggered = byVoice;
    setLastInputWasVoice(false);

    const userMsg: ChatMessage = {
      id: makeId('msg_u'),
      sessionId,
      role: 'user',
      content: text,
      reasoning: '',
      status: 'done',
      attachments: attsSnapshot.length > 0 ? attsSnapshot : undefined,
      variants: [],
      activeVariantIndex: 0,
      createdAt: now,
      updatedAt: now
    };
    if (explicitFact) {
      setExplicitRememberDraft({ roleId: roleSnapshot.id, sessionId, content: explicitFact,
        quote: text, sourceMsgId: userMsg.id });
    }

    const initialVariant: MessageVariant = {
      content: '',
      reasoning: '',
      status: 'streaming',
      modelUsed: activeModelId,
      providerName: activeProvider.name,
      createdAt: now + 1
    };

    const assistantMsg: ChatMessage = {
      id: makeId('msg_a'),
      sessionId,
      role: 'assistant',
      content: '',
      reasoning: '',
      status: 'streaming',
      requestId: reqId,
      modelUsed: activeModelId,
      providerName: activeProvider.name,
      variants: [initialVariant],
      activeVariantIndex: 0,
      createdAt: now + 1,
      updatedAt: now + 1
    };

    const nextMessages = [...messages, userMsg, assistantMsg];
    setMessages(nextMessages);
    setDraftText('');
    setQuotedMessage(null);
    setPendingAttachments([]);
    setActiveRequestId(reqId);
    activeRequestIdRef.current = reqId;
    isNearBottomRef.current = true;
    requestAnimationFrame(() => scrollToBottom(false));
    void auraBridge.listSessions(roleSnapshot.id, searchQuery).then(setSessions);

    const baseSysPrompt = buildCacheFriendlySystemPrompt({
      role: roleSnapshot,
      settings,
      enabledSkills: skills,
      memories,
      summaries,
      currentQuery: text
    });

    const pluginBefore = applyPluginsBeforeSend(pluginsRef.current, {
      systemPrompt: baseSysPrompt,
      userText: text,
      roleName: roleSnapshot.name,
      modelId: activeModelId
    });
    if (pluginBefore.errors.length) {
      setPluginErrors((prev) => {
        const next = { ...prev };
        for (const err of pluginBefore.errors) next[err.pluginId] = err.message;
        return next;
      });
    }
    const sysPrompt = pluginBefore.systemPrompt;
    const wireUserMsg = pluginBefore.userText !== text
      ? { ...userMsg, content: pluginBefore.userText }
      : userMsg;

    const wireMessages = buildTokenSavingWireMessages(
      [...messages, wireUserMsg],
      summaries,
      settings.timeAwareEnabled
    );

    const agentTools = buildAgentToolsSchema({
      settings,
      hasEmailConfigured,
      mcpServers
    });

    const tempVal = roleSnapshot.temperatureEnabled
      ? roleSnapshot.temperature
      : activeProvider.temperatureEnabled
      ? activeProvider.temperature
      : undefined;

    agentRunRef.current = {
      requestId: reqId,
      roleId: roleSnapshot.id,
      sessionId,
      assistantMsgId: assistantMsg.id,
      provider: activeProvider,
      modelId: activeModelId,
      systemPrompt: sysPrompt,
      temperature: tempVal,
      tools: agentTools,
      wireMessages,
      accumulatedToolSteps: [],
      hopCount: 0,
      retryCount: 0,
      originalQuery: pluginBefore.userText,
      sourceNumbers: new Map(),
      mode: chooseToolMode(promptGateways.current.has(toolCapabilityKey(activeProvider, activeModelId)) && activeProvider.toolMode !== 'off'
        ? { ...activeProvider, toolMode: 'prompt' } : activeProvider, wireMessages, agentTools),
      latest: assistantMsg,
      triggeredByVoiceInput: voiceTriggered
    };

    await startAgentTransport(agentRunRef.current, userMsg);
    } catch {
      const run = agentRunRef.current;
      if (run) {
        const failed = updateReply(run.latest, { status: 'error', errorText: '未能开始回复，请重试' });
        setMessages((list) => list.map((m) => m.id === failed.id ? failed : m));
        agentRunRef.current = null;
        activeRequestIdRef.current = null;
        setActiveRequestId(null);
      }
      showToast('未能开始回复，请重试');
    } finally {
      launchesRef.current = false;
      setSendGuard(false);
    }
  };

  const handleStop = async () => {
    const reqId = activeRequestIdRef.current;
    const run = agentRunRef.current;
    if (!reqId || !run || launchesRef.current) return;
    launchesRef.current = true;
    setSendGuard(true);
    activeRequestIdRef.current = null;
    agentRunRef.current = null;
    setActiveRequestId(null);
    const interrupted = updateReply(run.latest, {
      status: 'interrupted', errorText: '已停止', toolSteps: run.accumulatedToolSteps
    });
    setMessages((list) => list.map((m) => m.id === interrupted.id ? interrupted : m));
    try {
      await auraBridge.stopChatStream(reqId).catch(() => {});
      await auraBridge.upsertMessage(interrupted);
    } catch {
      showToast('回复保存失败');
    } finally {
      launchesRef.current = false;
      setSendGuard(false);
    }
  };

  const handleRegenerate = async (targetMsg: ChatMessage, overridePriorMessages?: ChatMessage[]) => {
    if (activeRequestIdRef.current || launchesRef.current || actionLocks.current.size || !activeSessionId) return;
    if (!isConfigured) {
      setProviderModalOpen(true);
      return;
    }

    const msgIndex = messages.findIndex((m) => m.id === targetMsg.id);
    if (msgIndex < 0 && !overridePriorMessages) return;
    const priorMessages = overridePriorMessages ?? messages.slice(0, msgIndex);
    if (priorMessages.length === 0) return;

    triggerLightHaptic();
    launchesRef.current = true;
    setSendGuard(true);

    const now = Date.now();
    const reqId = makeId('req');
    const prevVariants: MessageVariant[] =
      targetMsg.variants && targetMsg.variants.length > 0
        ? targetMsg.variants
        : [
            {
              content: targetMsg.content,
              reasoning: targetMsg.reasoning,
              status: targetMsg.status,
              errorText: targetMsg.errorText,
              modelUsed: targetMsg.modelUsed || activeModelId,
              providerName: targetMsg.providerName || activeProvider.name,
              createdAt: targetMsg.createdAt
            }
          ];

    const newVariant: MessageVariant = {
      content: '',
      reasoning: '',
      status: 'streaming',
      modelUsed: activeModelId,
      providerName: activeProvider.name,
      createdAt: now
    };

    const nextVariants = [...prevVariants, newVariant];
    const updatedAssistant: ChatMessage = {
      ...targetMsg,
      content: '',
      reasoning: '',
      toolSteps: [],
      status: 'streaming',
      requestId: reqId,
      errorText: undefined,
      modelUsed: activeModelId,
      providerName: activeProvider.name,
      variants: nextVariants,
      activeVariantIndex: nextVariants.length - 1,
      updatedAt: now
    };

    setMessages((prev) => prev.map((m) => (m.id === targetMsg.id ? updatedAssistant : m)));
    setActiveRequestId(reqId);
    activeRequestIdRef.current = reqId;

    const lastUserText =
      [...priorMessages].reverse().find((m) => m.role === 'user')?.content || '';
    const baseSysPrompt = buildCacheFriendlySystemPrompt({
      role: activeRole,
      settings,
      enabledSkills: skills,
      memories,
      summaries,
      currentQuery: lastUserText
    });
    const pluginBefore = applyPluginsBeforeSend(pluginsRef.current, {
      systemPrompt: baseSysPrompt,
      userText: lastUserText,
      roleName: activeRole.name,
      modelId: activeModelId
    });
    const sysPrompt = pluginBefore.systemPrompt;
    const adjustedPrior = pluginBefore.userText !== lastUserText
      ? priorMessages.map((m, idx) =>
          idx === priorMessages.length - 1 && m.role === 'user' ? { ...m, content: pluginBefore.userText } : m
        )
      : priorMessages;

    const wireMessages = buildTokenSavingWireMessages(
      adjustedPrior,
      summaries,
      settings.timeAwareEnabled
    );
    const agentTools = buildAgentToolsSchema({
      settings,
      hasEmailConfigured,
      mcpServers
    });
    const tempVal = activeRole.temperatureEnabled
      ? activeRole.temperature
      : activeProvider.temperatureEnabled
      ? activeProvider.temperature
      : undefined;

    agentRunRef.current = {
      requestId: reqId,
      roleId: activeRole.id,
      sessionId: activeSessionId,
      assistantMsgId: updatedAssistant.id,
      provider: activeProvider,
      modelId: activeModelId,
      systemPrompt: sysPrompt,
      temperature: tempVal,
      tools: agentTools,
      wireMessages,
      accumulatedToolSteps: [],
      hopCount: 0,
      retryCount: 0,
      originalQuery: pluginBefore.userText,
      sourceNumbers: new Map(),
      mode: chooseToolMode(promptGateways.current.has(toolCapabilityKey(activeProvider, activeModelId)) && activeProvider.toolMode !== 'off'
        ? { ...activeProvider, toolMode: 'prompt' } : activeProvider, wireMessages, agentTools),
      latest: updatedAssistant,
      triggeredByVoiceInput: false
    };

    try {
      await startAgentTransport(agentRunRef.current);
    } catch {
      const failed = updateReply(updatedAssistant, { status: 'error', errorText: '未能开始回复，请重试' });
      setMessages((list) => list.map((m) => m.id === failed.id ? failed : m));
      agentRunRef.current = null;
      activeRequestIdRef.current = null;
      setActiveRequestId(null);
    } finally {
      launchesRef.current = false;
      setSendGuard(false);
    }
  };

  const handleSwitchVariant = async (targetMsg: ChatMessage, nextIndex: number) => {
    const v = targetMsg.variants?.[nextIndex];
    if (!v) return;
    const updated: ChatMessage = {
      ...targetMsg,
      content: v.content,
      reasoning: v.reasoning,
      status: v.status,
      errorText: v.errorText,
      modelUsed: v.modelUsed,
      providerName: v.providerName,
      toolSteps: v.toolSteps || (nextIndex === targetMsg.activeVariantIndex ? targetMsg.toolSteps : undefined),
      activeVariantIndex: nextIndex,
      updatedAt: Date.now()
    };
    setMessages((prev) => prev.map((m) => (m.id === targetMsg.id ? updated : m)));
    await auraBridge.upsertMessage(updated);
  };

  // 单条消息语音朗读切换
  const handleToggleSpeak = async (msg: ChatMessage) => {
    const previous = speechRequest.current;
    const ticket = ++speechRequest.current;
    const wanted = () => speechRequest.current === ticket;
    setOfferVoicePack(false);
    if (speechTarget.current === msg.id) {
      speechTarget.current = null;
      setSpeakingMsgId(null);
      await auraBridge.stopSpeaking('chat-' + previous).catch(() => {});
      return;
    }
    speechTarget.current = msg.id;
    setSpeakingMsgId(msg.id);
    try {
      const result = await speakReply(scanToolText(msg.content).content, 'chat-' + ticket, settings.voice, providers, wanted);
      if (wanted() && result?.ok === false) {
        speechTarget.current = null;
        setSpeakingMsgId(null);
      }
    } catch (error) {
      if (!wanted()) return;
      speechTarget.current = null;
      setSpeakingMsgId(null);
      const e = error as Error & { code?: string };
      if (e.code === 'VOICE_PACK_REQUIRED') setOfferVoicePack(true);
      else showToast(e.message);
    }
  };

  // 确认执行敏感外部动作（发送邮件 / 添加到系统日历）
  const handleApproveAction = async (
    msg: ChatMessage,
    step: ToolExecutionStep,
    edited: NonNullable<ToolExecutionStep['pendingAction']>,
    showClock = false
  ) => {
    if (actionLocks.current.has(step.id)) return;
    actionLocks.current.add(step.id);
    try {
      const snapshot = (await auraBridge.listMessages(msg.sessionId)).find((m) => m.id === msg.id);
      const action = snapshot?.toolSteps?.find((s) => s.id === step.id);
      const legacyCard = action?.status === 'approved' && !action.actionReceipt && action.pendingAction?.type !== 'send_email';
      const canOpenClock = showClock && action?.pendingAction?.type === 'set_alarm' &&
        (action.actionReceipt === 'alarm_requested' || action.actionReceipt === 'alarm_opened');
      const canReopen = legacyCard || canOpenClock;
      if (!snapshot || snapshot.status === 'streaming' || !action || (!canReopen && action.status !== 'awaiting_approval')) {
        throw new Error('这张卡片已更新，请重新打开对话');
      }
      let actionReceipt: ToolExecutionStep['actionReceipt'];
      if (edited.type === 'send_email') {
        await auraBridge.confirmSendEmail({
          to: edited.to || '',
          subject: edited.subject || '',
          body: edited.body || ''
        });
        showToast('邮件已发送');
      } else if (edited.type === 'create_calendar') {
        const result = await auraBridge.createCalendarEvent({
          title: edited.title || '日程提醒',
          description: edited.description,
          location: edited.location,
          startMs: edited.startMs,
          endMs: edited.endMs
        });
        if (!result.eventUri) throw new Error('系统日历没有确认写入');
        actionReceipt = 'calendar_written';
      } else {
        const { state } = await auraBridge.setAlarm(edited.hour ?? -1, edited.minute ?? -1, edited.title || '提醒', showClock);
        actionReceipt = state === 'confirmed' ? 'alarm_confirmed' : state === 'opened' ? 'alarm_opened' : 'alarm_requested';
      }

      const latest = (await auraBridge.listMessages(msg.sessionId)).find((m) => m.id === msg.id) || snapshot;
      const updatedSteps = (latest.toolSteps || []).map((s) =>
        s.id === step.id ? { ...s, status: 'approved' as const, pendingAction: edited, actionReceipt, completedAt: Date.now() } : s
      );
      const updatedMsg = updateReply(latest, { toolSteps: updatedSteps });
      setMessages((prev) => prev.map((m) => (m.id === msg.id ? updatedMsg : m)));
      await auraBridge.upsertMessage(updatedMsg);
    } finally {
      actionLocks.current.delete(step.id);
    }
  };

  const handleRevokeMemoryBadge = async (msg: ChatMessage, memoryId: string) => {
    const targetMem = memories.find((m) => m.id === memoryId);
    if (targetMem) {
      await auraBridge.saveUserMemory({ ...targetMem, status: 'revoked', content: '', sourceQuote: '',
        sourceMsgId: undefined, sourceSessionId: undefined, pendingSuggestion: undefined });
      setMemories(await auraBridge.listMemories(activeRole.id));
    }
    const updatedBadges = (msg.memoryBadges || []).map((b) =>
      b.memoryId === memoryId ? { ...b, summary: '', revoked: true } : b
    );
    const updatedMsg = { ...msg, memoryBadges: updatedBadges };
    setMessages((prev) => prev.map((m) => (m.id === msg.id ? updatedMsg : m)));
    await auraBridge.upsertMessage(updatedMsg);
    showToast('已撤销该条记忆');
  };

  const handleConfirmExplicitRemember = async () => {
    if (!explicitRememberDraft) return;
    if (!explicitRememberDraft.content.trim()) return;
    const now = Date.now();
    const mem: MemoryItem = {
      id: `mem_cmd_${now}`,
      roleId: explicitRememberDraft.roleId,
      category: 'agreement',
      subjectKey: explicitRememberDraft.content.slice(0, 12),
      content: explicitRememberDraft.content,
      sourceQuote: explicitRememberDraft.quote,
      sourceSessionId: explicitRememberDraft.sessionId,
      sourceMsgId: explicitRememberDraft.sourceMsgId,
      temporalType: 'permanent',
      expiresAt: 0,
      starred: true,
      userLocked: true,
      version: 1,
      status: 'active',
      createdAt: now,
      updatedAt: now
    };
    await auraBridge.saveUserMemory(mem);
    const source = (await auraBridge.listMessages(explicitRememberDraft.sessionId)).find((m) => m.id === mem.sourceMsgId);
    if (source) {
      const updated = { ...source, memoryBadges: [...(source.memoryBadges || []), { memoryId: mem.id, summary: mem.content }] };
      await auraBridge.upsertMessage(updated);
      setMessages((items) => items.map((item) => item.id === updated.id ? updated : item));
    }
    if (explicitRememberDraft.roleId === activeRole.id) {
      setMemories(await auraBridge.listMemories(activeRole.id));
    }
    setExplicitRememberDraft(null);
    showToast('已作为核心记忆锁定保存');
  };

  useEffect(() => {
    if (!recordingVoice) { setMicLevel(0); return; }
    const started = Date.now();
    let pending = false;
    let alive = true;
    const timer = window.setInterval(() => {
      if (pending) return;
      pending = true;
      void auraBridge.pollRecordingLevel().then((sample) => {
        if (!alive || !recordRef.current) return;
        setMicLevel(sample.level);
        setVoiceElapsed(Math.floor((Date.now() - started) / 1000));
        if (callModeRef.current !== 'closed') {
          setCallTranscript(sample.partial);
          if (sample.endpoint && sample.partial.trim()) void handleFinishVoiceInput(true);
        }
      }).catch(() => {}).finally(() => { pending = false; });
    }, 120);
    return () => { alive = false; window.clearInterval(timer); };
  }, [recordingVoice, draftText, activeRequestId, activeSessionId, activeRole.id]);

  useEffect(() => {
    if (callMode === 'closed' || callMuted || recordingVoice || transcribingVoice || voiceStarting ||
        speakingMsgId || isStreaming || sendGuard || !isConfigured) return;
    if (document.visibilityState !== 'visible') return;
    const timer = window.setTimeout(() => void handleStartVoiceInput(), 430);
    return () => window.clearTimeout(timer);
  }, [callMode, callMuted, recordingVoice, transcribingVoice, voiceStarting, speakingMsgId, isStreaming, sendGuard, isConfigured]);

  useEffect(() => {
    const closeTop = (event: Event) => {
      if (providerModalOpen) setProviderModalOpen(false);
      else if (pluginsModalOpen) setPluginsModalOpen(false);
      else if (roleEditorOpen) setRoleEditorOpen(false);
      else if (skillsModalOpen) setSkillsModalOpen(false);
      else if (memoryModalOpen) setMemoryModalOpen(false);
      else if (rolePanelOpen) setRolePanelOpen(false);
      else if (plusMenuOpen) setPlusMenuOpen(false);
      else if (appearanceModalOpen) {
        const pageBack = document.querySelector<HTMLButtonElement>('[data-aura-settings-back]');
        if (pageBack) pageBack.click();
        else setAppearanceModalOpen(false);
      }
      else if (drawerOpen) setDrawerOpen(false);
      else if (callMode === 'full') { callModeRef.current = 'float'; setCallMode('float'); }
      else if (recordingVoice) void handleCancelVoiceInput();
      else return;
      event.preventDefault();
    };
    window.addEventListener('auraBack', closeTop);
    return () => window.removeEventListener('auraBack', closeTop);
  }, [providerModalOpen, pluginsModalOpen, roleEditorOpen, skillsModalOpen, memoryModalOpen, rolePanelOpen, plusMenuOpen, appearanceModalOpen, drawerOpen, callMode, recordingVoice]);

  const updateSettings = (patch: Partial<AppSettings>) => {
    void persistSettings({ ...settingsRef.current, ...patch }, providersRef.current)
      .catch(() => showToast('设置暂未保存'));
  };

  const handleUpdatePlugins = async (next: AuraPluginManifest[]) => {
    setPlugins(next);
    pluginsRef.current = next;
    await auraBridge.putKv(PLUGINS_KV_KEY, JSON.stringify(next));
  };

  const handleQuoteMessage = (msg: ChatMessage) => {
    const text = (msg.role === 'user' ? msg.content : scanToolText(msg.content).content).trim();
    if (!text) return;
    setQuotedMessage({ role: msg.role, text });
    textareaRef.current?.focus();
  };

  const handleEditUserMessage = async (targetMsg: ChatMessage, nextText: string) => {
    if (!nextText.trim() || activeRequestIdRef.current || launchesRef.current || !activeSessionId) return;
    const idx = messages.findIndex((m) => m.id === targetMsg.id);
    if (idx < 0) return;
    const updatedUser: ChatMessage = { ...targetMsg, content: nextText, updatedAt: Date.now() };
    await auraBridge.upsertMessage(updatedUser);
    const updatedList = messages.map((m) => (m.id === targetMsg.id ? updatedUser : m));
    setMessages(updatedList);
    const nextAssistant = updatedList[idx + 1];
    if (nextAssistant && nextAssistant.role === 'assistant') {
      await handleRegenerate(nextAssistant, updatedList.slice(0, idx + 1));
    } else {
      showToast('已更新消息');
    }
  };

  const doDelete = async (session: ChatSession) => {
    try {
      if (agentRunRef.current?.sessionId === session.id) await handleStop();
      await auraBridge.deleteSession(session.id);
      if (activeSessionIdRef.current === session.id) handleNewChat();
      if (activeRoleIdRef.current === session.roleId) {
        setSessions(await auraBridge.listSessions(session.roleId, searchQuery));
        setMemories(await auraBridge.listMemories(session.roleId));
      }
    } catch {
      showToast('未能删除这条对话');
    }
  };

  const queueDelete = (session: ChatSession) => {
    window.clearTimeout(deleteTask.current);
    if (pendingDelete) void doDelete(pendingDelete);
    setPendingDelete(session);
    deleteTask.current = window.setTimeout(() => {
      setPendingDelete(null);
      void doDelete(session);
    }, 4000);
  };
  const undoDelete = () => { window.clearTimeout(deleteTask.current); setPendingDelete(null); };

  const conversation = messages.length > 0;
  const heroMediaUrl = resolveRenderableMediaUrl(activeRole.avatarMediaPath, filesDirPath);
  const heroCoverUrl = resolveRenderableMediaUrl(activeRole.avatarCoverPath || activeRole.avatarMediaPath, filesDirPath);
  const avatarMood = recordingVoice ? 'listening' : speakingMsgId ? 'speaking' : isStreaming ? 'thinking' : 'idle';
  const activeLevel = avatarMood === 'speaking' ? speechLevel : micLevel;
  const hasDraftPayload = Boolean(draftText.trim() || pendingAttachments.length);
  const activeMemories = memories.filter((m) => m.status === 'active' && (!m.expiresAt || m.expiresAt > Date.now()));
  const nextMemory = activeMemories.find((m) => m.category === 'recent') || activeMemories[0];
  const activeMemoryIds = new Set(activeMemories.map((m) => m.id));
  const clockHour = new Date(shownTime).getHours();
  const greeting = (clockHour < 5 ? '夜深了' : clockHour < 11 ? '早上好' : clockHour < 14 ? '中午好' : clockHour < 19 ? '下午好' : '晚上好')
    + (settings.userName ? '，' + settings.userName : '');
  const latestAssistant = [...messages].reverse().find((m) => m.role === 'assistant');
  const latestAssistantId = latestAssistant?.id;
  const latestAssistantPreview = latestAssistant ? scanToolText(latestAssistant.content).content.trim() : '';
  const cleanModelLabel = resolveCleanModelName(activeModelId, plugins) || activeProvider.name || '未配置';
  const enabledPluginCount = plugins.filter((p) => p.enabled).length;
  const slashCommands = useMemo(() => collectEnabledSlashCommands(plugins), [plugins]);
  const matchedSlashCommands = useMemo(() => {
    if (!draftText.startsWith('/') || draftText.includes(' ') || draftText.includes('\n')) return [];
    const q = draftText.toLowerCase();
    return slashCommands.filter((c) => c.command.toLowerCase().startsWith(q)).slice(0, 5);
  }, [draftText, slashCommands]);

  const renderAvatar = (size: 'hero' | 'header' | 'panel' | 'mini' | 'call' | 'float', shared = false) =>
    <AuraAvatar size={size} state={avatarMood} avatarType={activeRole.avatarType} roleName={activeRole.name}
      mediaUrl={heroMediaUrl} coverUrl={heroCoverUrl} audioLevel={activeLevel}
      face={activeRole.avatarFace} reduceMotion={reduceMotion} shared={shared} />;
  const openSettings = (page: 'main' | 'voice' | 'data' = 'main') => {
    setAppearanceInitialTab(page);
    setAppearanceModalOpen(true);
  };
  const openEditor = (role: RoleProfile | null, next: 'avatar' | 'persona' = 'avatar') => {
    setRolePanelOpen(false);
    setEditingRoleTarget(role);
    setRoleEditorSection(next);
    setRoleEditorOpen(true);
  };
  const openMemory = (id: string | null = null) => {
    setHighlightMemoryId(id);
    setRolePanelOpen(false);
    setMemoryModalOpen(true);
  };
  const detachPicker = (ref: React.RefObject<HTMLInputElement>) => {
    setPlusMenuOpen(false);
    ref.current?.click();
  };
  const waves = <div aria-hidden="true" className="mx-1 flex h-8 min-w-0 flex-1 items-center justify-center gap-[2px]">
    {Array.from({ length: 24 }, (_, i) =>
      <span key={i} className="w-[2px] shrink-0 rounded-full bg-accent transition-[height] duration-100"
        style={{ height: (3 + micLevel * 23 * (0.35 + 0.65 * Math.sin((i + 1) * 0.62) ** 2)) + 'px' }} />
    )}
  </div>;
  const elapsed = Math.floor(voiceElapsed / 60) + ':' + String(voiceElapsed % 60).padStart(2, '0');
  const callStatus = speakingMsgId ? '正在说…' : isStreaming || transcribingVoice ? '想一下…' : callMuted ? '已静音' : '正在听…';

  if (!ready) return <div className="grid h-full place-items-center bg-canvas text-subhead text-fg/65" role="status">{toastBanner || 'Aura'}</div>;

  return <MotionConfig reducedMotion={reduceMotion ? 'always' : 'user'}>
    <LayoutGroup>
      <div className="aura-app-root flex w-full flex-col overflow-hidden bg-canvas text-fg/90">
        <input ref={imageInputRef} type="file" accept="image/*" multiple hidden
          onChange={(e) => void handleFilesSelected(e, true)} />
        <input ref={cameraInputRef} type="file" accept="image/*" capture="environment" hidden
          onChange={(e) => void handleFilesSelected(e, true)} />
        <input ref={docInputRef} type="file" multiple hidden
          accept=".pdf,.docx,.xlsx,.xls,.csv,.txt,.md,.json,.py,.js,.ts,.tsx,.java,.c,.cpp,.html,.xml,.yaml,.yml,.log"
          onChange={(e) => void handleFilesSelected(e, false)} />

        <header className="relative z-20 flex shrink-0 items-center justify-between bg-canvas/95 px-4 backdrop-blur-md md:px-6"
          style={{ minHeight: 'calc(54px + var(--safe-top))', paddingTop: 'var(--safe-top)' }}>
          <button type="button" aria-label="历史对话" className="aura-sunk-circle" onClick={() => setDrawerOpen(true)}><Menu size={19} /></button>
          {conversation && <button type="button" aria-label="Aura 角色面板" onClick={() => setRolePanelOpen(true)}
            className="absolute left-1/2 top-[calc(var(--safe-top)+6px)] flex min-h-10 max-w-[64%] -translate-x-1/2 items-center gap-2 rounded-full px-3 transition-colors hover:bg-s2 active:bg-s3">
            {callMode !== 'full' && renderAvatar('header', callMode === 'closed')}
            <motion.span className="flex min-w-0 items-center gap-1" initial={{ opacity: 0 }} animate={{ opacity: 1 }}
              transition={{ duration: .15, delay: reduceMotion ? 0 : .22 }}>
              <span className="aura-serif truncate text-[17px] font-bold text-fg">{activeRole.name}</span>
              <ChevronDown size={13} className="shrink-0 text-faint" />
            </motion.span>
          </button>}
          <button type="button" aria-label="新对话" className="aura-sunk-circle" onClick={handleNewChat}><SquarePen size={18} /></button>
          <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-full h-5 bg-gradient-to-b from-canvas to-transparent" />
        </header>

        <main ref={scrollContainerRef} onScroll={handleScroll} onTouchStart={() => { scrollToEndUntil.current = 0; }}
          onWheel={() => { scrollToEndUntil.current = 0; }} className="relative min-h-0 flex-1 overflow-y-auto px-5 sm:px-6 md:px-10">
          {conversation ? <div className="mx-auto flex w-full max-w-[44rem] flex-col gap-6 pb-8 pt-4">
            {messages.map((msg, index) => {
              const preceding = messages.slice(0, index).reverse().find((m) => m.role === 'user');
              const imageHint = preceding?.attachments?.some((a) => a.kind === 'image');
              const docHint = preceding?.attachments?.some((a) => a.kind === 'document');
              const decorated = msg.memoryBadges?.length
                ? { ...msg, memoryBadges: msg.memoryBadges.map((badge) => activeMemoryIds.has(badge.memoryId)
                    ? badge : { ...badge, revoked: true, summary: '' }) }
                : msg;
              return <MessageItem key={msg.id} message={decorated} filesDirPath={filesDirPath} isGeneratingAny={isStreaming || sendGuard}
                speakingMsgId={speakingMsgId} last={msg.id === latestAssistantId} reduceMotion={reduceMotion}
                statusHint={imageHint ? '正在看图…' : docHint ? '正在读文件…' : '想一下…'} avatar={msg.status === 'streaming' ? renderAvatar('mini') : null}
                onRegenerate={(m) => void handleRegenerate(m)} onSwitchVariant={(m, index) => void handleSwitchVariant(m, index)}
                onToggleSpeak={(m) => void handleToggleSpeak(m)} onApproveAction={handleApproveAction} onOpenMemoryItem={openMemory}
                onRevokeMemoryBadge={(m, id) => void handleRevokeMemoryBadge(m, id).catch(() => showToast('未能更新记忆'))}
                onEditUserMessage={handleEditUserMessage} onQuoteMessage={handleQuoteMessage} />;
            })}
          </div> : <section className="aura-home mx-auto flex min-h-full max-w-[38rem] flex-col items-center justify-center pb-6 text-center">
            <p className="mb-4 text-caption text-faint tabular-nums">
              {(() => {
                const d = new Date(shownTime);
                return `${d.getMonth() + 1} 月 ${d.getDate()} 日 · ${d.toLocaleDateString('zh-CN', { weekday: 'long' })}`;
              })()}
            </p>
            {callMode !== 'full' && <button type="button" aria-label="Aura 角色面板" className="aura-home-avatar relative rounded-full"
              onClick={() => setRolePanelOpen(true)}>{renderAvatar('hero', callMode === 'closed')}</button>}
            <motion.h1 className="aura-serif mt-[var(--hero-gap)] max-w-full whitespace-nowrap text-[32px] leading-[1.28] text-fg"
              style={Array.from(greeting).length > 10
                ? { fontSize: 'clamp(18px, calc((100vw - 52px) / ' + Array.from(greeting).length + '), 32px)' } : undefined}
              initial={reduceMotion ? false : { opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }}>
              {greeting}
            </motion.h1>
            {settings.enableCalendarTools && upcomingEvent ? <p className="aura-home-context mt-2.5 line-clamp-2 max-w-[300px] text-callout text-muted">
              {new Date(upcomingEvent.startMs).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
              {' · '}{upcomingEvent.title}
            </p> : nextMemory ? <button type="button" className="aura-home-context mt-2 min-h-9 max-w-[310px] rounded-full px-3 text-callout text-muted transition-colors hover:bg-s2"
              onClick={() => openMemory(nextMemory.id)}><span className="line-clamp-2">{nextMemory.content}</span></button> : (
              <p className="aura-home-context mt-2 text-callout text-muted">{activeRole.tagline || '随时在侧，想聊什么都可以'}</p>
            )}
            {!isConfigured && <button type="button" className="aura-primary relative mt-6 px-6" onClick={() => setProviderModalOpen(true)}>连接对话模型</button>}
          </section>}
        </main>

        {offerVoicePack && <div className="pointer-events-none absolute inset-x-3 top-[calc(var(--safe-top)+56px)] z-[30] flex justify-center">
          <div className="pointer-events-auto flex items-center gap-1 rounded-full border border-hairline bg-s1 px-3 shadow-sm">
            <button type="button" className="min-h-10 px-2 text-subhead text-fg" onClick={() => { setOfferVoicePack(false); openSettings('voice'); }}>下载中文语音包</button>
            <button type="button" className="aura-icon h-8 w-8" aria-label="关闭语音提示" onClick={() => setOfferVoicePack(false)}><X size={15} /></button>
          </div>
        </div>}
        {toastBanner && <div role="status" className="pointer-events-none absolute inset-x-3 top-[calc(var(--safe-top)+56px)] z-[65] flex justify-center">
          <div className="max-w-[min(90%,500px)] rounded-full bg-fg px-4 py-2 text-center text-subhead text-canvas">{toastBanner}</div>
        </div>}
        {pendingDelete && !drawerOpen && <button type="button" className="aura-secondary z-20 mx-auto my-2" onClick={undoDelete}>已删除 · 撤销</button>}
        {showScrollBottomBtn && <div className="relative z-20 flex shrink-0 justify-center pb-1">
          <motion.button type="button" aria-label="回到底部" initial={{ opacity: 0 }} animate={{ opacity: 1 }}
            className="grid min-h-10 min-w-10 place-items-center rounded-full"
            onClick={() => scrollToBottom(!reduceMotion)}>
            <motion.span layout className="flex h-9 min-w-9 items-center justify-center gap-1.5 rounded-full border border-hairline bg-s1 px-2.5 text-subhead text-fg shadow-sm">
              <ArrowDown size={16} />{isStreaming && <span className="pr-1">新消息</span>}
            </motion.span>
          </motion.button>
        </div>}

        {explicitRememberDraft && <div className="aura-card z-20 mx-5 mb-2 grid grid-cols-[1fr_auto] items-center gap-2 sm:mx-auto sm:w-[min(95%,44rem)]">
          <label className="flex min-w-0 items-center gap-2"><span className="h-2 w-2 shrink-0 rounded-full bg-accent" />
            <input aria-label="要记住的内容" className="w-full bg-transparent text-callout outline-none" value={explicitRememberDraft.content}
              onChange={(e) => setExplicitRememberDraft((p) => p ? { ...p, content: e.target.value } : p)} />
          </label>
          <div className="flex shrink-0 gap-1">
            <button type="button" className="aura-icon h-9 w-9" aria-label="忽略记忆" onClick={() => setExplicitRememberDraft(null)}><X size={16} /></button>
            <button type="button" className="aura-primary min-h-9 px-3.5 text-subhead" onClick={() => void handleConfirmExplicitRemember().catch(() => showToast('未能保存记忆'))}>记住</button>
          </div>
        </div>}

        <footer className="relative z-20 shrink-0 bg-canvas px-4 pt-2 sm:px-6 md:px-10" style={{ paddingBottom: 'max(var(--composer-bottom, 14px), var(--aura-bottom))' }}>
          <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-full h-7 bg-gradient-to-t from-canvas to-transparent" />
          {!conversation && isConfigured && !recordingVoice && callMode === 'closed' && <div className="aura-home-context mx-auto mb-3 max-w-[44rem]">
            <div className="aura-group">
              {[
                ...(hasEmailConfigured ? [{ label: '查今天邮件', request: '看看今天的未读邮件，有重要内容的话给我摘要。' }] : []),
                ...(settings.enableCalendarTools ? [{ label: '看看明天日程', request: '帮我看看明天有哪些日程' }] : []),
                ...(settings.enableWebTools ? [{ label: '帮我查点最新资料', request: '帮我查一下' }] : []),
                { label: '随便聊聊，放空一下', request: '我们随便聊聊吧' }
              ].slice(0, 3).map(({ label, request }) => (
                <button
                  type="button"
                  key={label}
                  className="aura-row min-h-[48px] gap-3 active:bg-s2/65"
                  onClick={() => { setDraftText(request); textareaRef.current?.focus(); }}
                >
                  <span className="flex items-center gap-3 text-callout text-fg">
                    <Sparkles size={15} className="shrink-0 text-faint" />
                    <span>{label}</span>
                  </span>
                </button>
              ))}
            </div>
          </div>}

          {/* 插件斜杠指令联想托盘 */}
          {matchedSlashCommands.length > 0 && (
            <div className="mx-auto mb-2 max-w-[44rem] overflow-hidden rounded-[18px] border border-hairline bg-s1 p-1">
              {matchedSlashCommands.map((cmd) => (
                <button
                  key={cmd.pluginId + cmd.command}
                  type="button"
                  onClick={() => {
                    setDraftText(cmd.command + ' ');
                    textareaRef.current?.focus();
                  }}
                  className="flex w-full items-center justify-between gap-3 rounded-[12px] px-3 py-2 text-left transition-colors hover:bg-s2 active:bg-s3"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <code className="rounded bg-s2 px-1.5 py-0.5 font-mono text-caption font-semibold text-accent">{cmd.command}</code>
                    <span className="truncate text-subhead font-medium text-fg">{cmd.label}</span>
                  </span>
                  {cmd.description && <span className="hidden truncate text-caption text-faint sm:inline">{cmd.description}</span>}
                </button>
              ))}
            </div>
          )}

          {callMode === 'float' && <motion.button type="button" aria-label="恢复语音通话" drag="x" dragConstraints={{ left: 0, right: 0 }}
            dragElastic={0.7} dragSnapToOrigin onDragEnd={(_, info) => {
              if (Math.abs(info.offset.x) > 38) setCallLeft(info.offset.x < 0);
            }} onClick={() => { callModeRef.current = 'full'; setCallMode('full'); }}
            className={'absolute bottom-full mb-3 rounded-full ' + (callLeft ? 'left-4' : 'right-4')}>{renderAvatar('float', true)}</motion.button>}

          <motion.div layout={!reduceMotion ? 'size' : false} transition={{ type: 'spring', stiffness: 500, damping: 35, mass: 0.8 }}
            className="aura-composer mx-auto max-w-[44rem]">
            {quotedMessage && (
              <div className="mx-1.5 mb-1 mt-1 flex items-center gap-2 rounded-[12px] bg-s2 px-3 py-1.5 text-caption text-muted">
                <Quote size={13} className="shrink-0 text-faint" />
                <span className="min-w-0 flex-1 truncate">{quotedMessage.text}</span>
                <button type="button" aria-label="取消引用" className="grid h-6 w-6 shrink-0 place-items-center rounded-full hover:bg-s3"
                  onClick={() => setQuotedMessage(null)}><X size={13} /></button>
              </div>
            )}
            {!!pendingAttachments.length && <div className="no-scrollbar flex gap-2 overflow-x-auto px-1.5 pb-1 pt-1.5">
              {pendingAttachments.map((att) => (
                <div key={att.id} className="relative h-14 shrink-0 overflow-hidden rounded-[12px] border border-hairline bg-s2">
                  {att.kind === 'image' ? <img src={att.previewUrl || resolveRenderableMediaUrl(att.mediaRelPath, filesDirPath)} alt={att.name} className="h-14 w-14 object-cover" /> :
                    <div className="flex h-14 w-[160px] items-center gap-1.5 pl-2 pr-5"><FileText size={16} className="shrink-0 text-faint" />
                      <div className="min-w-0">
                        <p className="truncate text-caption">{att.name}</p>
                        <p className="text-caption text-faint">{Math.max(1, Math.round(att.sizeBytes / 1024))} KB</p>
                      </div>
                    </div>}
                  <button type="button" aria-label="移除附件" className="absolute right-1 top-1 grid h-[18px] w-[18px] place-items-center rounded-full bg-fg/80 text-canvas"
                    onClick={() => setPendingAttachments((list) => list.filter((a) => a.id !== att.id))}><X size={11} /></button>
                </div>
              ))}
            </div>}
            {recordingVoice && callMode === 'closed' ? <div className="flex min-h-11 items-center gap-1.5 px-1">
              <button type="button" aria-label="取消听写" className="aura-sunk-circle h-9 w-9" onClick={() => void handleCancelVoiceInput()}><X size={18} /></button>
              {waves}
              <span aria-live="off" className="shrink-0 text-caption text-faint tabular-nums">{elapsed}</span>
              <button type="button" aria-label="结束听写" className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-fg text-canvas" onClick={() => void handleFinishVoiceInput()}><Check size={19} /></button>
            </div> : <div className="flex min-h-11 items-end gap-1.5 px-0.5">
              <button type="button" aria-label="添加附件或快捷开关" className="aura-sunk-circle mb-0.5 h-9 w-9" disabled={attachmentBusy}
                onClick={() => setPlusMenuOpen((value) => !value)}>
                {attachmentBusy ? <Loader2 size={18} className="animate-spin" /> : <Plus size={19} />}
              </button>
              <textarea ref={textareaRef} rows={1} aria-label="问问 Aura" placeholder="问问 Aura"
                className="min-h-10 min-w-0 flex-1 resize-none bg-transparent px-1 py-2 text-[max(16px,1rem)] leading-6 text-fg placeholder:text-faint focus-visible:outline-none"
                value={draftText} onChange={(e) => setDraftText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && window.innerWidth >= 768 && hasDraftPayload && !isStreaming) {
                    e.preventDefault();
                    void handleSend();
                  }
                }} />
              <AnimatePresence initial={false} mode="popLayout">
                {!isStreaming && !hasDraftPayload && <motion.button key="mic" type="button" aria-label="语音输入"
                  initial={{ opacity: 0, scale: .85 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: .85, pointerEvents: 'none' }}
                  className="aura-sunk-circle mb-0.5 h-9 w-9" disabled={voiceStarting || transcribingVoice || callMode !== 'closed'}
                  onClick={() => void handleStartVoiceInput()}>
                  {voiceStarting || transcribingVoice ? <Loader2 size={17} className="animate-spin" /> : <Mic size={18} />}
                </motion.button>}
              </AnimatePresence>
              <motion.button layout type="button" aria-label={isStreaming ? '停止生成' : hasDraftPayload ? '发送消息' : '语音通话'}
                onPointerDown={(event) => {
                  if (hasDraftPayload && document.activeElement === textareaRef.current) event.preventDefault();
                }}
                disabled={!isStreaming && (sendGuard || transcribingVoice || (hasDraftPayload && attachmentBusy))}
                whileTap={reduceMotion ? undefined : { scale: .94 }} className="relative mb-0.5 grid h-10 w-10 shrink-0 place-items-center rounded-full bg-fg text-canvas disabled:opacity-35"
                onClick={() => { if (isStreaming) void handleStop(); else if (hasDraftPayload) void handleSend(); else openCall(); }}>
                {isStreaming && <span className="aura-orbit absolute -inset-0.5 rounded-full border-[1.5px] border-accent border-b-transparent border-l-transparent" />}
                <span className="relative">{isStreaming ? <Square size={12} fill="currentColor" /> :
                  hasDraftPayload ? <ArrowUp size={20} /> : <AudioLines size={18} />}</span>
              </motion.button>
            </div>}
          </motion.div>
        </footer>

        <SpringModalSheet open={plusMenuOpen} title="添加与快捷切换" reduceMotion={reduceMotion} onClose={() => setPlusMenuOpen(false)}>
          <div className="grid grid-cols-3 gap-2.5">
            {([
              ['相册', ImageIcon, imageInputRef], ['拍照', Camera, cameraInputRef], ['文件', FileUp, docInputRef]
            ] as const).map(([label, Icon, ref]) => <button type="button" key={label}
              className="grid min-h-[76px] w-full place-items-center gap-1 rounded-md border border-hairline bg-s1 px-2 py-3 text-subhead font-medium text-fg/90 active:bg-s2"
              onClick={() => detachPicker(ref)}><Icon size={21} />{label}</button>)}
          </div>
          <div className="aura-group mt-3.5 divide-y divide-hairline">
            <ToggleRow label="联网搜索" checked={settings.enableWebTools}
              onChange={(enableWebTools) => updateSettings({ enableWebTools })} />
            <SettingRow
              label="切换模型"
              value={cleanModelLabel}
              onClick={() => { setPlusMenuOpen(false); setProviderModalOpen(true); }}
            />
            <SettingRow
              label="插件与规则"
              value={`${enabledPluginCount} 个启用`}
              onClick={() => { setPlusMenuOpen(false); setPluginsModalOpen(true); }}
            />
          </div>
        </SpringModalSheet>

        <DrawerSidebar open={drawerOpen} sessions={sessions.filter((s) => s.id !== pendingDelete?.id)}
          activeSessionId={activeSessionId} searchQuery={searchQuery} userName={settings.userName} reduceMotion={reduceMotion} onSearchChange={setSearchQuery}
          onSelectSession={(id) => void handleSelectSession(id)} onClose={() => setDrawerOpen(false)} onSettings={() => openSettings()}
          onTogglePin={async (s) => {
            await auraBridge.upsertSession({ ...s, pinned: !s.pinned });
            setSessions(await auraBridge.listSessions(activeRole.id, searchQuery));
          }}
          onRenameSession={async (s, title) => {
            await auraBridge.upsertSession({ ...s, title });
            setSessions(await auraBridge.listSessions(activeRole.id, searchQuery));
          }}
          onDeleteSession={queueDelete} undo={pendingDelete ? undoDelete : undefined} />

        <SpringModalSheet open={rolePanelOpen} title={activeRole.name} tall reduceMotion={reduceMotion} onClose={() => setRolePanelOpen(false)}>
          <div className="pb-5 pt-3 text-center">
            {renderAvatar('panel')}
            <p className="mt-4 font-serif text-title">{activeRole.name}</p>
            {activeRole.tagline && <p className="mt-1 text-callout text-fg/60">{activeRole.tagline}</p>}
          </div>
          <div className="aura-group divide-y divide-hairline">
            <SettingRow label="当前模型" value={cleanModelLabel} onClick={() => { setRolePanelOpen(false); setProviderModalOpen(true); }} />
            <SettingRow label="插件中心" value={`${enabledPluginCount} 个启用`} onClick={() => { setRolePanelOpen(false); setPluginsModalOpen(true); }} />
            <SettingRow label="记忆" value={activeMemories.length} onClick={() => openMemory()} />
            <SettingRow label="形象与性格" onClick={() => openEditor(activeRole)} />
            <SettingRow label="声音" onClick={() => { setRolePanelOpen(false); openSettings('voice'); }} />
          </div>
          {roles.length > 0 && (
            <>
              <div className="mb-2 mt-5 flex items-center justify-between px-1">
                <p className="text-caption font-medium text-fg/50">其他角色</p>
                <button type="button" className="inline-flex min-h-8 items-center gap-1 rounded-full bg-s2 px-3 text-caption text-fg/75 active:bg-s3"
                  onClick={() => openEditor(null)}><Plus size={13} /> 新建</button>
              </div>
              <div className="flex flex-wrap gap-2">
                {roles.map((role) => <button type="button" key={role.id} aria-pressed={role.id === activeRole.id}
                  className={'min-h-10 rounded-full border px-3.5 text-subhead transition-colors ' + (role.id === activeRole.id ? 'border-fg/25 bg-s2 font-semibold text-fg' : 'border-hairline bg-s1 text-fg/70 active:bg-s2')}
                  onClick={() => { setRolePanelOpen(false); void handleSelectRole(role.id); }}>{role.name}</button>)}
              </div>
            </>
          )}
        </SpringModalSheet>

        <SettingsCenter open={appearanceModalOpen} settings={settings} providers={providers} budget={budgetStats}
          count={activeMemories.length} pluginCount={enabledPluginCount}
          email={hasEmailConfigured} reduceMotion={reduceMotion} initial={appearanceInitialTab} onUpdate={updateSettings}
          onClose={() => setAppearanceModalOpen(false)} onOpenModel={() => setProviderModalOpen(true)}
          onPickFile={() => { setAppearanceModalOpen(false); docInputRef.current?.click(); }}
          onOpenMemory={() => openMemory()} onOpenSkills={() => setSkillsModalOpen(true)}
          onOpenPlugins={() => setPluginsModalOpen(true)}
          onEditRole={(section) => openEditor(activeRole, section)}
          onRestored={reloadAllStateFromDb} busyWithChat={isStreaming || sendGuard}
          onDeleteChats={async () => {
            const all = await auraBridge.listSessions(activeRole.id);
            for (const item of all) await auraBridge.deleteSession(item.id);
            handleNewChat();
            setSessions([]);
            setMemories(await auraBridge.listMemories(activeRole.id));
          }} />

        <ProviderModal open={providerModalOpen} providers={providers} activeProviderId={settings.activeProviderId}
          hasActiveSessionMessages={conversation} plugins={plugins} reduceMotion={reduceMotion} onClose={() => setProviderModalOpen(false)}
          onSaveProviders={async (nextList, nextActiveId, nextKeyMap) => {
            const explicitNative = nextList.find((p) => p.id === nextActiveId && p.toolMode === 'native');
            if (explicitNative) {
              promptGateways.current.delete(toolCapabilityKey(explicitNative, explicitNative.modelId));
              await auraBridge.putKv('prompt_tool_gateways', JSON.stringify([...promptGateways.current]));
            }
            providersRef.current = nextList;
            setProviders(nextList);
            setKeyMap((previous) => ({ ...previous, ...nextKeyMap }));
            await persistSettings({ ...settingsRef.current, activeProviderId: nextActiveId }, nextList);
            const chosen = nextList.find((p) => p.id === nextActiveId);
            if (activeSessionObj && conversation && chosen) {
              await auraBridge.upsertSession({ ...activeSessionObj, sessionModelOverride: { providerId: chosen.id, modelId: chosen.modelId } });
              setSessions(await auraBridge.listSessions(activeRole.id, searchQuery));
            }
          }} />

        <MemoryDrawerModal open={memoryModalOpen} role={activeRole} memories={memories}
          highlightMemoryId={highlightMemoryId} notice={memoryNotice}
          onSaveMemory={async (memory) => {
            await auraBridge.saveUserMemory(memory);
            setMemories(await auraBridge.listMemories(activeRole.id));
            if (memory.status === 'revoked') {
              setMessages((items) => items.map((m) => ({ ...m, memoryBadges: m.memoryBadges?.map((b) =>
                b.memoryId === memory.id ? { ...b, revoked: true, summary: '' } : b) })));
            }
          }}
          onClose={() => setMemoryModalOpen(false)} />

        <SkillsAndConnectorsModal open={skillsModalOpen} settings={settings} skills={skills} mcpServers={mcpServers}
          onUpdateSettings={(next) => updateSettings(next)}
          onUpdateSkills={async (next) => { setSkills(next); await auraBridge.putKv('skills_v2', JSON.stringify(next)); }}
          onUpdateMcpServers={async (next) => { setMcpServers(next); await auraBridge.putKv('mcp_servers_v2', JSON.stringify(next)); }}
          onEmailStatusChanged={setHasEmailConfigured} onClose={() => setSkillsModalOpen(false)} />

        <PluginsModal
          open={pluginsModalOpen}
          plugins={plugins}
          runtimeErrors={pluginErrors}
          reduceMotion={reduceMotion}
          onUpdatePlugins={(next) => void handleUpdatePlugins(next)}
          onClose={() => setPluginsModalOpen(false)}
        />

        <RoleEditorModal open={roleEditorOpen} role={editingRoleTarget} providers={providers} filesDirPath={filesDirPath}
          reduceMotion={reduceMotion} initial={roleEditorSection} onSave={handleSaveRole} onDelete={handleDeleteRole}
          onClose={() => setRoleEditorOpen(false)} />

        {callMode === 'full' && (
          <VoiceCallOverlay
            roleName={activeRole.name}
            statusLabel={callStatus}
            transcript={callTranscript}
            assistantPreview={latestAssistantPreview}
            toastBanner={toastBanner}
            muted={callMuted}
            speaking={Boolean(speakingMsgId)}
            thinking={isStreaming || transcribingVoice}
            listening={recordingVoice}
            audioLevel={activeLevel}
            reduceMotion={reduceMotion}
            avatar={renderAvatar('call', true)}
            onMinimize={() => { callModeRef.current = 'float'; setCallMode('float'); }}
            onToggleMute={() => { if (!callMuted) void handleCancelVoiceInput(); setCallMuted(!callMuted); }}
            onInterrupt={() => void handleInterruptCall()}
            onSwitchToText={() => closeCall(true)}
            onHangUp={() => closeCall()}
          />
        )}
      </div>
    </LayoutGroup>
  </MotionConfig>;
};
