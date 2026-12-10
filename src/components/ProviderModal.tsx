import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  Loader2,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  XCircle
} from 'lucide-react';
import type {
  ApiKeyInfo,
  ConnectionTestResult,
  ProviderConfig,
  ProviderProtocol
} from '../types';
import { auraBridge } from '../bridge/auraNative';
import {
  buildChatEndpoint,
  isTemperatureSupported,
  normalizeBaseUrl,
  PROVIDER_PRESETS
} from '../utils/urlAndPrompts';
import { SpringModalSheet } from './SpringModalSheet';

interface ProviderModalProps {
  open: boolean;
  providers: ProviderConfig[];
  activeProviderId: string;
  hasActiveSessionMessages: boolean;
  reduceMotion?: boolean;
  onClose: () => void;
  onSaveProviders: (
    nextList: ProviderConfig[],
    nextActiveId: string,
    keyMapUpdate: Record<string, ApiKeyInfo>
  ) => void;
}

export const ProviderModal: React.FC<ProviderModalProps> = ({
  open,
  providers,
  activeProviderId,
  hasActiveSessionMessages,
  reduceMotion = false,
  onClose,
  onSaveProviders
}) => {
  const [list, setList] = useState<ProviderConfig[]>(providers);
  const [selectedId, setSelectedId] = useState<string>(activeProviderId);
  const [keyMap, setKeyMap] = useState<Record<string, ApiKeyInfo>>({});

  const [presetId, setPresetId] = useState<string>('custom_openai');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [showKey, setShowKey] = useState(false);

  const [fetchingModels, setFetchingModels] = useState(false);
  const [modelOptions, setModelOptions] = useState<string[]>([]);
  const [modelsHint, setModelsHint] = useState('');

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null);
  const [copiedDiag, setCopiedDiag] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');

  useEffect(() => {
    if (!open) return;
    const initList = providers.length > 0 ? providers : [];
    setList(initList);
    const targetId = initList.some((p) => p.id === activeProviderId)
      ? activeProviderId
      : initList[0]?.id || 'default-provider';
    setSelectedId(targetId);
    setApiKeyInput('');
    setTestResult(null);
    setModelsHint('');
    setFormError('');

    void (async () => {
      const m: Record<string, ApiKeyInfo> = {};
      for (const p of initList) {
        m[p.id] = await auraBridge.getApiKeyInfo(p.id);
      }
      setKeyMap(m);
    })();
  }, [open, providers, activeProviderId]);

  const current = useMemo(
    () => list.find((p) => p.id === selectedId) || list[0],
    [list, selectedId]
  );

  useEffect(() => {
    if (!current) return;
    const matched = PROVIDER_PRESETS.find(
      (p) => p.defaultBaseUrl && p.defaultBaseUrl === current.baseUrl
    );
    setPresetId(matched ? matched.id : 'custom_openai');
    setApiKeyInput('');
    setTestResult(null);
    setModelOptions([]);
    setModelsHint('');
  }, [selectedId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!open || !current) return null;

  const updateCurrent = (patch: Partial<ProviderConfig>) => {
    setList((prev) => prev.map((p) => (p.id === current.id ? { ...p, ...patch } : p)));
  };

  const handleAddProvider = () => {
    const newId = `prov_${Date.now()}`;
    const nextItem: ProviderConfig = {
      id: newId,
      name: `接口 ${list.length + 1}`,
      protocol: 'openai_compat',
      baseUrl: '',
      modelId: '',
      temperatureEnabled: false,
      temperature: 0.7
    };
    setList((prev) => [...prev, nextItem]);
    setSelectedId(newId);
  };

  const handleDeleteCurrent = async () => {
    if (list.length <= 1) return;
    await auraBridge.deleteApiKey(current.id);
    const nextList = list.filter((p) => p.id !== current.id);
    setList(nextList);
    setSelectedId(nextList[0].id);
  };

  const handleSelectPreset = (nextPresetId: string) => {
    setPresetId(nextPresetId);
    const found = PROVIDER_PRESETS.find((p) => p.id === nextPresetId);
    if (!found) return;
    updateCurrent({
      name: found.label,
      protocol: found.protocol,
      baseUrl: found.defaultBaseUrl || current.baseUrl
    });
    setTestResult(null);
  };

  const savedKeyInfo = keyMap[current.id] || { hasKey: false, maskedKey: '' };
  const currentPreset =
    PROVIDER_PRESETS.find((p) => p.id === presetId) || PROVIDER_PRESETS[0];
  const resolvedEndpoint = buildChatEndpoint(current.baseUrl, current.protocol);
  const supportsTemp = isTemperatureSupported(current.modelId);

  const handleFetchModels = async () => {
    setFormError('');
    setModelsHint('');
    const cleanUrl = normalizeBaseUrl(current.baseUrl, current.protocol);
    if (!cleanUrl) {
      setFormError('请先填写服务地址');
      return;
    }
    if (!apiKeyInput.trim() && !savedKeyInfo.hasKey) {
      setFormError('请先粘贴 API Key');
      return;
    }
    setFetchingModels(true);
    try {
      const res = await auraBridge.fetchModels({
        providerId: current.id,
        protocol: current.protocol,
        baseUrl: cleanUrl,
        tempApiKey: apiKeyInput.trim() || undefined
      });
      if (res.ok && res.models.length > 0) {
        setModelOptions(res.models);
        if (!current.modelId.trim()) {
          updateCurrent({ modelId: res.models[0] });
        }
        setModelsHint(`已拉取 ${res.models.length} 个模型，可点选或手填`);
      } else {
        setModelsHint(res.errorMessage || '该接口未开放列表，请直接手填模型 ID');
      }
    } finally {
      setFetchingModels(false);
    }
  };

  const handleTest = async () => {
    setFormError('');
    const cleanUrl = normalizeBaseUrl(current.baseUrl, current.protocol);
    if (!cleanUrl || (!apiKeyInput.trim() && !savedKeyInfo.hasKey) || !current.modelId.trim()) {
      setFormError('请先填齐服务地址、API Key 与模型 ID');
      return;
    }
    setTesting(true);
    setTestResult(null);
    try {
      const res = await auraBridge.testConnection({
        providerId: current.id,
        protocol: current.protocol,
        baseUrl: cleanUrl,
        modelId: current.modelId.trim(),
        tempApiKey: apiKeyInput.trim() || undefined
      });
      setTestResult(res);
      updateCurrent({
        lastReachable: res.reachable,
        lastTextTestOk: res.textTestOk,
        lastLatencyMs: res.latencyMs,
        lastTestAt: Date.now(),
        lastTestSummary: res.humanMessage
      });
    } finally {
      setTesting(false);
    }
  };

  const handleCopyDiag = async () => {
    if (!testResult?.diagnosticText) return;
    try {
      await navigator.clipboard.writeText(testResult.diagnosticText);
    } catch {
      // ignore
    }
    setCopiedDiag(true);
    setTimeout(() => setCopiedDiag(false), 1600);
  };

  const handleSaveAndActivate = async () => {
    setFormError('');
    const cleanUrl = normalizeBaseUrl(current.baseUrl, current.protocol);
    if (!cleanUrl) {
      setFormError('服务地址不能为空');
      return;
    }
    if (!apiKeyInput.trim() && !savedKeyInfo.hasKey) {
      setFormError('请粘贴 API Key');
      return;
    }
    if (!current.modelId.trim()) {
      setFormError('请填写模型 ID');
      return;
    }

    setSaving(true);
    try {
      const nextKeyMap = { ...keyMap };
      if (apiKeyInput.trim()) {
        nextKeyMap[current.id] = await auraBridge.saveApiKey(current.id, apiKeyInput.trim());
      }
      const normalizedList = list.map((p) =>
        p.id === current.id
          ? {
              ...p,
              name: p.name.trim() || currentPreset.label,
              baseUrl: cleanUrl,
              modelId: p.modelId.trim(),
              temperatureEnabled: supportsTemp ? p.temperatureEnabled : false
            }
          : p
      );
      onSaveProviders(normalizedList, current.id, nextKeyMap);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <SpringModalSheet
      open={open}
      title="对话模型"
      maxWidthClass="sm:max-w-xl"
      reduceMotion={reduceMotion}
      onClose={onClose}
      footer={
        <div className="flex items-center gap-3">
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSaveAndActivate()}
            className="aura-primary w-full"
          >
            {saving ? '正在连接' : '使用此模型'}
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        {/* 顶部已存多接口芯片栏 */}
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
          {list.map((p) => {
            const active = p.id === current.id;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => setSelectedId(p.id)}
                className={`shrink-0 min-h-[38px] px-3.5 rounded-full text-xs font-medium transition-colors ${
                  active
                    ? 'bg-[#0D0D0D] text-white dark:bg-[#ECECEC] dark:text-[#0D0D0D]'
                    : 'bg-s2 text-fg/65'
                }`}
              >
                {p.name}
              </button>
            );
          })}
          <button
            type="button"
            onClick={handleAddProvider}
            className="shrink-0 min-h-[38px] px-3 rounded-full bg-s2 text-xs font-medium inline-flex items-center gap-1"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>新增接口</span>
          </button>
        </div>

        {/* 接口名与快速预设模板 */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div>
            <label className="block text-xs text-fg/65 mb-1">
              服务商
            </label>
            <select
              value={presetId}
              onChange={(e) => handleSelectPreset(e.target.value)}
              className="w-full min-h-[44px] px-3 rounded-xl bg-s2 text-xs outline-none"
            >
              {PROVIDER_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs text-fg/65">名称</label>
              {list.length > 1 && (
                <button
                  type="button"
                  onClick={() => void handleDeleteCurrent()}
                  className="text-[11px] text-red-500 inline-flex items-center gap-0.5"
                >
                  <Trash2 className="w-3 h-3" />
                  删除此接口
                </button>
              )}
            </div>
            <input
              type="text"
              value={current.name}
              onChange={(e) => updateCurrent({ name: e.target.value })}
              className="w-full min-h-[44px] px-3 rounded-xl bg-s2 text-xs outline-none"
            />
          </div>
        </div>

        {/* 协议与地址 */}
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <label className="text-xs font-medium text-fg/65">
              服务地址
            </label>
            <div className="inline-flex rounded-lg bg-s2 p-0.5 text-[11px]">
              {(
                [
                  { id: 'openai_compat', label: 'OpenAI 兼容' },
                  { id: 'anthropic', label: 'Claude 协议' }
                ] as Array<{ id: ProviderProtocol; label: string }>
              ).map((pt) => (
                <button
                  key={pt.id}
                  type="button"
                  onClick={() => updateCurrent({ protocol: pt.id })}
                  className={`px-2 py-1 rounded-md ${
                    current.protocol === pt.id
                      ? 'bg-white dark:bg-[#383838] font-medium shadow-sm'
                      : 'opacity-65'
                  }`}
                >
                  {pt.label}
                </button>
              ))}
            </div>
          </div>

          <input
            type="url"
            value={current.baseUrl}
            onChange={(e) => updateCurrent({ baseUrl: e.target.value })}
            placeholder="https://api.example.com/v1"
            className="w-full min-h-[46px] px-3.5 rounded-xl bg-s2 text-sm outline-none"
          />
        </div>

        {/* API Key */}
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <label className="text-xs font-medium text-fg/65">
              密钥
            </label>

          </div>
          <div className="relative flex items-center">
            <input
              type={showKey ? 'text' : 'password'}
              value={apiKeyInput}
              onChange={(e) => setApiKeyInput(e.target.value)}
              placeholder={
                savedKeyInfo.hasKey
                  ? '已保存'
                  : '粘贴 sk-... 密钥'
              }
              className="w-full min-h-[46px] pl-3.5 pr-12 rounded-xl bg-s2 text-sm outline-none"
            />
            <button
              type="button"
              onClick={() => setShowKey((v) => !v)}
              className="absolute right-1 min-w-[44px] min-h-[44px] inline-flex items-center justify-center text-[#676767]"
            >
              {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
        </div>

        {/* 模型 ID */}
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <label className="text-xs font-medium text-fg/65">
              模型
            </label>
            <button
              type="button"
              disabled={fetchingModels}
              onClick={() => void handleFetchModels()}
              className="inline-flex items-center gap-1 min-h-[34px] px-2.5 rounded-lg text-xs bg-s2"
            >
              {fetchingModels ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5" />
              )}
              <span>获取列表</span>
            </button>
          </div>

          <input
            type="text"
            value={current.modelId}
            onChange={(e) => updateCurrent({ modelId: e.target.value })}
            placeholder={currentPreset.placeholderModel}
            className="w-full min-h-[46px] px-3.5 rounded-xl bg-s2 text-sm outline-none"
          />

          {modelOptions.length > 0 && (
            <select
              value={modelOptions.includes(current.modelId) ? current.modelId : ''}
              onChange={(e) => {
                if (e.target.value) updateCurrent({ modelId: e.target.value });
              }}
              className="mt-2 w-full min-h-[42px] px-3 rounded-xl bg-s2 text-xs outline-none"
            >
              <option value="">选择模型</option>
              {modelOptions.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          )}
          {modelsHint && (
            <p className="mt-1 text-[11px] text-fg/65">{modelsHint}</p>
          )}
        </div>

        {hasActiveSessionMessages && current.id !== activeProviderId && (
          <div className="rounded-xl p-3 bg-neutral-100 dark:bg-[#222222] text-xs text-fg/65">
            继续这次对话时，历史消息会发给新服务。
          </div>
        )}

        <details className="aura-group">
          <summary className="aura-row cursor-pointer">高级</summary>
          <label className="aura-row">
            技能方式
            <select className="aura-field w-auto" value={current.toolMode || ''}
              onChange={(e) => updateCurrent({ toolMode: (e.target.value || undefined) as ProviderConfig['toolMode'] })}>
              <option value="">自动</option><option value="prompt">兼容模式</option>
              <option value="native">标准模式</option><option value="off">关闭</option>
            </select>
          </label>
        </details>

        {/* 测试连通性 */}
        <div className="pt-2 border-t border-neutral-200 dark:border-neutral-800">
          <div className="flex items-center justify-between gap-2">

            <button
              type="button"
              disabled={testing}
              onClick={() => void handleTest()}
              className="min-h-[42px] px-4 rounded-xl border border-neutral-300 dark:border-neutral-700 text-xs font-medium inline-flex items-center gap-1.5"
            >
              {testing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>测试连接</span>
            </button>
          </div>

          {testResult && (
            <div className="mt-3 rounded-xl p-3.5 bg-[#F4F4F4] dark:bg-[#222222] text-xs space-y-2">
              <div className="flex flex-wrap items-center gap-3">
                <span className="inline-flex items-center gap-1 font-medium">
                  {testResult.reachable ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <XCircle className="w-4 h-4 text-red-500" />
                  )}
                  服务可达：{testResult.reachable ? '已连通' : '未连通'}
                </span>
                <span className="inline-flex items-center gap-1 font-medium">
                  {testResult.textTestOk ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <XCircle className="w-4 h-4 text-red-500" />
                  )}
                  文字测试：
                  {testResult.textTestOk ? `通过 (${testResult.latencyMs} ms)` : '未通过'}
                </span>
              </div>
              <div className="font-medium">{testResult.humanMessage}</div>
              <div className="text-fg/65">{testResult.nextStepHint}</div>
              {!testResult.textTestOk && (
                <button
                  type="button"
                  onClick={() => void handleCopyDiag()}
                  className="inline-flex items-center gap-1 min-h-[34px] px-2.5 rounded-lg bg-white dark:bg-[#171717] border border-neutral-200 dark:border-neutral-700 text-[11px]"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>{copiedDiag ? '已复制脱敏诊断' : '复制诊断信息（不含密钥）'}</span>
                </button>
              )}
            </div>
          )}
        </div>

        {formError && (
          <div className="rounded-xl px-3.5 py-2.5 bg-red-50 dark:bg-red-950/40 text-red-600 dark:text-red-300 text-xs">
            {formError}
          </div>
        )}
      </div>
    </SpringModalSheet>
  );
};
