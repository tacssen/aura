import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ClipboardPaste,
  Copy,
  Eye,
  EyeOff,
  Loader2,
  Plus,
  RefreshCw,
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
  isTemperatureSupported,
  normalizeBaseUrl,
  PROVIDER_PRESETS
} from '../utils/urlAndPrompts';
import {
  parseSmartRelayPaste,
  resolveCleanModelName,
  translateRelayError,
  type AuraPluginManifest
} from '../utils/pluginEngine';
import { SpringModalSheet } from './SpringModalSheet';
import { AuraSelectField } from './AuraControls';

interface ProviderModalProps {
  open: boolean;
  providers: ProviderConfig[];
  activeProviderId: string;
  hasActiveSessionMessages: boolean;
  plugins?: AuraPluginManifest[];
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
  plugins,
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
  const [pasteNotice, setPasteNotice] = useState('');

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
    setPasteNotice('');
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
    setPasteNotice('');
  }, [selectedId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!open || !current) return null;

  const updateCurrent = (patch: Partial<ProviderConfig>) => {
    setList((prev) => prev.map((p) => (p.id === current.id ? { ...p, ...patch } : p)));
  };

  const handleSmartPaste = async () => {
    setFormError('');
    setPasteNotice('');
    try {
      const raw = await navigator.clipboard.readText();
      const parsed = parseSmartRelayPaste(raw);
      if (!parsed.baseUrl && !parsed.apiKey && !parsed.modelId) {
        setPasteNotice('剪贴板中未识别到链接或 sk- 密钥');
        return;
      }
      const patch: Partial<ProviderConfig> = {};
      if (parsed.baseUrl) patch.baseUrl = parsed.baseUrl;
      if (parsed.modelId) patch.modelId = parsed.modelId;
      if (Object.keys(patch).length) updateCurrent(patch);
      if (parsed.apiKey) setApiKeyInput(parsed.apiKey);
      const found = [
        parsed.baseUrl ? '地址' : '',
        parsed.apiKey ? '密钥' : '',
        parsed.modelId ? '模型' : ''
      ].filter(Boolean);
      setPasteNotice(`已自动识别并填入：${found.join('、')}`);
    } catch {
      setPasteNotice('请直接在下方粘贴地址与密钥');
    }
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

  const translatedFailure = testResult && !testResult.textTestOk
    ? translateRelayError(`${testResult.statusCode || ''} ${testResult.humanMessage || ''}`)
    : null;

  return (
    <SpringModalSheet
      open={open}
      title="对话模型"
      maxWidthClass="sm:max-w-xl"
      reduceMotion={reduceMotion}
      onClose={onClose}
      footer={
        <button
          type="button"
          disabled={saving}
          onClick={() => void handleSaveAndActivate()}
          className="aura-primary w-full"
        >
          {saving ? '正在连接' : '使用此模型'}
        </button>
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
                className={`shrink-0 min-h-[38px] px-3.5 rounded-full border text-subhead transition-colors ${
                  active
                    ? 'border-fg/25 bg-s2 font-semibold text-fg'
                    : 'border-hairline bg-s1 text-fg/65 active:bg-s2'
                }`}
              >
                {p.name}
              </button>
            );
          })}
          <button
            type="button"
            onClick={handleAddProvider}
            className="shrink-0 min-h-[38px] px-3 rounded-full border border-hairline bg-s1 text-subhead font-medium text-fg/75 inline-flex items-center gap-1 active:bg-s2"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>新增接口</span>
          </button>
        </div>

        {/* 一键智能识别中转分享链接与密钥 */}
        <div className="flex items-center justify-between gap-2 rounded-md border border-hairline bg-s1 px-3.5 py-2.5">
          <span className="text-caption text-fg/65">一键识别已复制的链接与密钥</span>
          <button
            type="button"
            onClick={() => void handleSmartPaste()}
            className="inline-flex min-h-8 shrink-0 items-center gap-1 rounded-full bg-s2 px-3 text-caption font-medium text-fg/85 active:bg-s3"
          >
            <ClipboardPaste size={13} /> 智能粘贴
          </button>
        </div>
        {pasteNotice && <p className="text-caption text-accent">{pasteNotice}</p>}

        {/* 服务商预设与名称 */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-caption text-fg/60 mb-1.5">服务商</label>
            <AuraSelectField
              title="选择服务商预设"
              value={presetId}
              reduceMotion={reduceMotion}
              options={PROVIDER_PRESETS.map((p) => ({ value: p.id, label: p.label }))}
              onChange={handleSelectPreset}
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-caption text-fg/60">名称</label>
              {list.length > 1 && (
                <button
                  type="button"
                  onClick={() => void handleDeleteCurrent()}
                  className="text-caption text-danger inline-flex items-center gap-0.5"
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
              className="aura-field min-h-[44px]"
            />
          </div>
        </div>

        {/* 协议与地址 */}
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <label className="text-caption font-medium text-fg/60">服务地址</label>
            <div className="inline-flex rounded-[10px] bg-s2 p-0.5 text-caption">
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
                  className={`px-2.5 py-1 rounded-[8px] transition-colors ${
                    current.protocol === pt.id
                      ? 'bg-s1 font-medium text-fg/90 shadow-sm'
                      : 'text-fg/55'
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
            className="aura-field min-h-[46px]"
          />
        </div>

        {/* API Key */}
        <div>
          <label className="block text-caption font-medium text-fg/60 mb-1.5">密钥</label>
          <div className="relative flex items-center">
            <input
              type={showKey ? 'text' : 'password'}
              value={apiKeyInput}
              onChange={(e) => setApiKeyInput(e.target.value)}
              placeholder={savedKeyInfo.hasKey ? '已加密保存（留空保持不变）' : '粘贴 sk-... 密钥'}
              className="aura-field min-h-[46px] pr-12"
            />
            <button
              type="button"
              aria-label={showKey ? '隐藏密钥' : '显示密钥'}
              onClick={() => setShowKey((v) => !v)}
              className="absolute right-1 min-w-[44px] min-h-[44px] inline-flex items-center justify-center text-fg/55"
            >
              {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
        </div>

        {/* 模型 ID */}
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <label className="text-caption font-medium text-fg/60">模型</label>
            <button
              type="button"
              disabled={fetchingModels}
              onClick={() => void handleFetchModels()}
              className="inline-flex items-center gap-1 min-h-8 px-3 rounded-full text-caption bg-s2 text-fg/80 active:bg-s3"
            >
              {fetchingModels ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
              <span>获取列表</span>
            </button>
          </div>

          <input
            type="text"
            value={current.modelId}
            onChange={(e) => updateCurrent({ modelId: e.target.value })}
            placeholder={currentPreset.placeholderModel}
            className="aura-field min-h-[46px]"
          />

          {modelOptions.length > 0 && (
            <div className="mt-2">
              <AuraSelectField
                title="从上游列表选择模型"
                placeholder="从已拉取列表选择模型"
                value={modelOptions.includes(current.modelId) ? current.modelId : ''}
                reduceMotion={reduceMotion}
                options={modelOptions.map((m) => {
                  const clean = resolveCleanModelName(m, plugins);
                  return {
                    value: m,
                    label: clean,
                    description: clean !== m ? m : undefined
                  };
                })}
                onChange={(m) => { if (m) updateCurrent({ modelId: m }); }}
              />
            </div>
          )}
          {modelsHint && <p className="mt-1.5 text-caption text-fg/55">{modelsHint}</p>}
        </div>

        {hasActiveSessionMessages && current.id !== activeProviderId && (
          <div className="rounded-md bg-s2/75 p-3 text-caption text-fg/65">
            继续这次对话时，历史消息会发给新模型。
          </div>
        )}

        <details className="aura-group">
          <summary className="aura-row cursor-pointer text-subhead text-fg/65">高级</summary>
          <div className="aura-row border-t border-hairline">
            <span>技能调用方式</span>
            <div className="max-w-[58%]">
              <AuraSelectField
                compact
                title="技能调用方式"
                value={current.toolMode || ''}
                reduceMotion={reduceMotion}
                options={[
                  { value: '', label: '自动', description: '中转与识图自动用兼容协议' },
                  { value: 'prompt', label: '兼容模式', description: '通用稳定，适合中转站' },
                  { value: 'native', label: '标准模式', description: '官方原生函数调用' },
                  { value: 'off', label: '关闭', description: '纯文字对话' }
                ]}
                onChange={(v) => updateCurrent({ toolMode: (v || undefined) as ProviderConfig['toolMode'] })}
              />
            </div>
          </div>
        </details>

        {/* 测试连通性 */}
        <div className="pt-2 border-t border-hairline">
          <button
            type="button"
            disabled={testing}
            onClick={() => void handleTest()}
            className="aura-secondary min-h-10 text-subhead"
          >
            {testing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>测试连接</span>
          </button>

          {testResult && (
            <div className="mt-3 aura-card space-y-2 text-subhead">
              <div className="flex flex-wrap items-center gap-3">
                <span className="inline-flex items-center gap-1 font-medium">
                  {testResult.reachable ? (
                    <CheckCircle2 className="w-4 h-4 text-success" />
                  ) : (
                    <XCircle className="w-4 h-4 text-danger" />
                  )}
                  服务：{testResult.reachable ? '已连通' : '未连通'}
                </span>
                <span className="inline-flex items-center gap-1 font-medium">
                  {testResult.textTestOk ? (
                    <CheckCircle2 className="w-4 h-4 text-success" />
                  ) : (
                    <XCircle className="w-4 h-4 text-danger" />
                  )}
                  回复：{testResult.textTestOk ? `通过 (${testResult.latencyMs} ms)` : '未通过'}
                </span>
              </div>
              <div className="font-medium text-fg/90">{translatedFailure ? translatedFailure.title : testResult.humanMessage}</div>
              <div className="text-caption text-fg/60">{translatedFailure ? translatedFailure.actionHint : testResult.nextStepHint}</div>
              {!testResult.textTestOk && (
                <button
                  type="button"
                  onClick={() => void handleCopyDiag()}
                  className="aura-secondary min-h-8 px-3 text-caption"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>{copiedDiag ? '已复制脱敏诊断' : '复制诊断信息'}</span>
                </button>
              )}
            </div>
          )}
        </div>

        {formError && (
          <div className="rounded-md bg-danger/10 px-3.5 py-2.5 text-subhead text-danger">
            {formError}
          </div>
        )}
      </div>
    </SpringModalSheet>
  );
};
