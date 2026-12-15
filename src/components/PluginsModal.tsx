import { useRef, useState } from 'react';
import {
  ChevronRight,
  Download,
  FileUp,
  Layers,
  Plus,
  Puzzle,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  Trash2
} from 'lucide-react';
import {
  validateImportedPlugin,
  type AuraPluginManifest,
  type AuraPluginRuleSet
} from '../utils/pluginEngine';
import { SpringModalSheet } from './SpringModalSheet';
import { AuraConfirmSheet, AuraSelectField } from './AuraControls';

interface PluginsModalProps {
  open: boolean;
  plugins: AuraPluginManifest[];
  runtimeErrors?: Record<string, string>;
  reduceMotion?: boolean;
  onUpdatePlugins: (next: AuraPluginManifest[]) => void;
  onClose: () => void;
}

const categoryLabel: Record<AuraPluginManifest['category'], string> = {
  relay: '接口守护',
  prompt: '规则增强',
  workflow: '快捷指令',
  tool: '扩展工具'
};

function CategoryIcon({ category }: { category: AuraPluginManifest['category'] }) {
  if (category === 'relay') return <Shield size={16} className="shrink-0 text-fg/65" />;
  if (category === 'prompt') return <Layers size={16} className="shrink-0 text-fg/65" />;
  if (category === 'workflow') return <Terminal size={16} className="shrink-0 text-fg/65" />;
  return <Puzzle size={16} className="shrink-0 text-fg/65" />;
}

export function PluginsModal({
  open,
  plugins,
  runtimeErrors = {},
  reduceMotion,
  onUpdatePlugins,
  onClose
}: PluginsModalProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [importingJson, setImportingJson] = useState(false);
  const [rawJson, setRawJson] = useState('');
  const [notice, setNotice] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<AuraPluginManifest | null>(null);

  // 新建声明式插件表单
  const [draftName, setDraftName] = useState('');
  const [draftDesc, setDraftDesc] = useState('');
  const [draftCategory, setDraftCategory] = useState<AuraPluginManifest['category']>('prompt');
  const [draftPromptAppend, setDraftPromptAppend] = useState('');
  const [draftSlashCmd, setDraftSlashCmd] = useState('');
  const [draftSlashTemplate, setDraftSlashTemplate] = useState('');

  // 新建规则集草稿
  const [addingRule, setAddingRule] = useState(false);
  const [ruleName, setRuleName] = useState('');
  const [rulePrompt, setRulePrompt] = useState('');

  const fileRef = useRef<HTMLInputElement>(null);
  const selected = plugins.find((p) => p.id === selectedId) || null;

  const updateOne = (id: string, updater: (p: AuraPluginManifest) => AuraPluginManifest) => {
    onUpdatePlugins(
      plugins.map((p) => (p.id === id ? { ...updater(p), updatedAt: Date.now() } : p))
    );
  };

  const handleImportText = (text: string) => {
    setNotice('');
    try {
      const manifest = validateImportedPlugin(text);
      onUpdatePlugins([...plugins, manifest]);
      setRawJson('');
      setImportingJson(false);
      setSelectedId(manifest.id);
      setNotice(`已导入「${manifest.name}」`);
    } catch (e) {
      setNotice((e as Error).message);
    }
  };

  const handleFileImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    handleImportText(await file.text());
  };

  const handleCreateCustom = () => {
    setNotice('');
    if (!draftName.trim()) {
      setNotice('请填写插件名称');
      return;
    }
    const now = Date.now();
    const cmd = draftSlashCmd.trim();
    const manifest: AuraPluginManifest = {
      id: 'plugin_' + now,
      name: draftName.trim(),
      version: '1.0.0',
      description: draftDesc.trim() || '自定义扩展插件',
      author: '我创建的',
      category: draftCategory,
      builtIn: false,
      enabled: true,
      hooks: draftPromptAppend.trim()
        ? { systemPromptAppend: draftPromptAppend.trim() }
        : undefined,
      slashCommands:
        cmd && draftSlashTemplate.trim()
          ? [
              {
                command: cmd.startsWith('/') ? cmd : '/' + cmd,
                label: draftName.trim(),
                template: draftSlashTemplate.includes('{{input}}')
                  ? draftSlashTemplate.trim()
                  : draftSlashTemplate.trim() + '\n\n{{input}}'
              }
            ]
          : undefined,
      createdAt: now,
      updatedAt: now
    };
    onUpdatePlugins([...plugins, manifest]);
    setDraftName('');
    setDraftDesc('');
    setDraftPromptAppend('');
    setDraftSlashCmd('');
    setDraftSlashTemplate('');
    setCreating(false);
    setSelectedId(manifest.id);
    setNotice(`已创建插件「${manifest.name}」`);
  };

  const handleExportPlugin = async (plugin: AuraPluginManifest) => {
    const payload = JSON.stringify(plugin, null, 2);
    try {
      await navigator.clipboard.writeText(payload);
      setNotice('已复制插件 JSON 清单到剪贴板');
    } catch {
      setNotice('无法访问剪贴板');
    }
  };

  const handleAddRuleSet = (plugin: AuraPluginManifest) => {
    if (!ruleName.trim() || !rulePrompt.trim()) return;
    const nextRule: AuraPluginRuleSet = {
      id: 'rule_' + Date.now(),
      name: ruleName.trim(),
      enabled: true,
      prompt: rulePrompt.trim()
    };
    updateOne(plugin.id, (p) => ({ ...p, ruleSets: [...(p.ruleSets || []), nextRule] }));
    setRuleName('');
    setRulePrompt('');
    setAddingRule(false);
  };

  const resetViews = () => {
    setSelectedId(null);
    setCreating(false);
    setImportingJson(false);
    setAddingRule(false);
    setNotice('');
  };

  return (
    <>
      <SpringModalSheet
        open={open}
        title={selected ? selected.name : creating ? '新建插件' : importingJson ? '导入插件' : '插件中心'}
        subtitle={
          selected
            ? `${categoryLabel[selected.category]} · v${selected.version}`
            : !creating && !importingJson
            ? '类 DSH 模块化扩展 · 即装即用、独立热开关与异常隔离'
            : undefined
        }
        tall
        reduceMotion={reduceMotion}
        onClose={() => {
          if (selected || creating || importingJson) resetViews();
          else onClose();
        }}
      >
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          hidden
          onChange={(e) => void handleFileImport(e)}
        />

        {/* 插件详情配置页 */}
        {selected ? (
          <div className="space-y-4">
            <div className="aura-card space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-callout text-fg/80 leading-relaxed">{selected.description}</p>
                  {runtimeErrors[selected.id] && (
                    <p className="mt-2 rounded-sm bg-danger/10 px-2.5 py-1.5 text-caption text-danger">
                      上次运行已安全隔离：{runtimeErrors[selected.id]}
                    </p>
                  )}
                </div>
                <input
                  type="checkbox"
                  role="switch"
                  aria-label="启用插件"
                  checked={selected.enabled}
                  onChange={(e) => updateOne(selected.id, (p) => ({ ...p, enabled: e.target.checked }))}
                  className="aura-switch"
                />
              </div>
            </div>

            {/* 规则集开关（类 DSH Clean 规则集面板） */}
            {selected.ruleSets && (
              <section className="space-y-2">
                <div className="flex items-center justify-between px-1">
                  <h3 className="text-subhead text-fg/55">规则集</h3>
                  <button
                    type="button"
                    className="inline-flex min-h-8 items-center gap-1 rounded-full bg-s2 px-3 text-caption font-medium text-fg/80 active:bg-s3"
                    onClick={() => setAddingRule((v) => !v)}
                  >
                    <Plus size={13} /> 添加规则
                  </button>
                </div>

                {addingRule && (
                  <div className="aura-card space-y-2.5">
                    <input
                      className="aura-field"
                      placeholder="规则名称（如：精简回复 / 代码审查）"
                      value={ruleName}
                      onChange={(e) => setRuleName(e.target.value)}
                    />
                    <textarea
                      rows={3}
                      className="aura-field"
                      placeholder="输入叠加给模型的规则内容…"
                      value={rulePrompt}
                      onChange={(e) => setRulePrompt(e.target.value)}
                    />
                    <div className="flex justify-end gap-2">
                      <button type="button" className="aura-secondary min-h-9 px-3 text-subhead" onClick={() => setAddingRule(false)}>
                        取消
                      </button>
                      <button
                        type="button"
                        className="aura-primary min-h-9 px-4 text-subhead"
                        disabled={!ruleName.trim() || !rulePrompt.trim()}
                        onClick={() => handleAddRuleSet(selected)}
                      >
                        保存规则
                      </button>
                    </div>
                  </div>
                )}

                <div className="aura-group divide-y divide-hairline">
                  {selected.ruleSets.map((rule) => (
                    <label key={rule.id} className="aura-row items-start">
                      <span className="min-w-0 flex-1 pr-2">
                        <span className="block text-callout font-medium text-fg/90">{rule.name}</span>
                        {rule.description && (
                          <span className="mt-0.5 block text-caption text-fg/55">{rule.description}</span>
                        )}
                      </span>
                      <input
                        type="checkbox"
                        role="switch"
                        checked={rule.enabled}
                        onChange={(e) =>
                          updateOne(selected.id, (p) => ({
                            ...p,
                            ruleSets: (p.ruleSets || []).map((r) =>
                              r.id === rule.id ? { ...r, enabled: e.target.checked } : r
                            )
                          }))
                        }
                        className="aura-switch mt-0.5"
                      />
                    </label>
                  ))}
                </div>
              </section>
            )}

            {/* 斜杠快捷指令预览 */}
            {selected.slashCommands && selected.slashCommands.length > 0 && (
              <section className="space-y-2">
                <h3 className="px-1 text-subhead text-fg/55">支持的快捷指令</h3>
                <div className="aura-group divide-y divide-hairline">
                  {selected.slashCommands.map((cmd) => (
                    <div key={cmd.command} className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <code className="rounded-md bg-s2 px-2 py-0.5 font-mono text-caption font-semibold text-fg/90">
                          {cmd.command}
                        </code>
                        <span className="text-callout font-medium text-fg/90">{cmd.label}</span>
                      </div>
                      {cmd.description && (
                        <p className="mt-1 text-caption text-fg/55">{cmd.description}</p>
                      )}
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* 动态 Schema 设置项 */}
            {selected.settingsSchema && selected.settingsSchema.length > 0 && (
              <section className="space-y-2">
                <h3 className="px-1 text-subhead text-fg/55">参数配置</h3>
                <div className="aura-group divide-y divide-hairline">
                  {selected.settingsSchema.map((field) => {
                    const currentVal = selected.settings?.[field.key] ?? field.defaultValue;
                    const setVal = (val: boolean | string | number) =>
                      updateOne(selected.id, (p) => ({
                        ...p,
                        settings: { ...(p.settings || {}), [field.key]: val }
                      }));

                    if (field.type === 'boolean') {
                      return (
                        <label key={field.key} className="aura-row">
                          <span className="min-w-0 flex-1 pr-2">
                            <span className="block text-callout">{field.label}</span>
                            {field.description && (
                              <span className="mt-0.5 block text-caption text-fg/55">{field.description}</span>
                            )}
                          </span>
                          <input
                            type="checkbox"
                            role="switch"
                            checked={Boolean(currentVal)}
                            onChange={(e) => setVal(e.target.checked)}
                            className="aura-switch"
                          />
                        </label>
                      );
                    }

                    if (field.type === 'number') {
                      const num = Number(currentVal) || Number(field.defaultValue) || 1;
                      const min = field.min ?? 0;
                      const max = field.max ?? 10;
                      return (
                        <div key={field.key} className="aura-row">
                          <span className="min-w-0 flex-1">{field.label}</span>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              aria-label="减少"
                              className="aura-icon h-9 w-9 bg-s2"
                              onClick={() => setVal(Math.max(min, num - 1))}
                            >
                              −
                            </button>
                            <span className="w-7 text-center text-callout font-semibold tabular-nums">{num}</span>
                            <button
                              type="button"
                              aria-label="增加"
                              className="aura-icon h-9 w-9 bg-s2"
                              onClick={() => setVal(Math.min(max, num + 1))}
                            >
                              +
                            </button>
                          </div>
                        </div>
                      );
                    }

                    if (field.type === 'select' && field.options?.length) {
                      return (
                        <div key={field.key} className="aura-row">
                          <span className="shrink-0">{field.label}</span>
                          <div className="max-w-[60%]">
                            <AuraSelectField
                              compact
                              title={field.label}
                              value={String(currentVal)}
                              options={field.options}
                              reduceMotion={reduceMotion}
                              onChange={(v) => setVal(v)}
                            />
                          </div>
                        </div>
                      );
                    }

                    return (
                      <div key={field.key} className="space-y-1.5 px-4 py-3">
                        <label className="block text-subhead text-fg/70">{field.label}</label>
                        {field.type === 'textarea' ? (
                          <textarea
                            rows={3}
                            className="aura-field text-callout"
                            placeholder={field.placeholder}
                            value={String(currentVal || '')}
                            onChange={(e) => setVal(e.target.value)}
                          />
                        ) : (
                          <input
                            type="text"
                            className="aura-field text-callout"
                            placeholder={field.placeholder}
                            value={String(currentVal || '')}
                            onChange={(e) => setVal(e.target.value)}
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {/* 底部操作按钮 */}
            <div className="flex flex-wrap gap-2 pt-1">
              <button type="button" className="aura-secondary flex-1" onClick={() => setSelectedId(null)}>
                返回列表
              </button>
              <button
                type="button"
                className="aura-secondary"
                onClick={() => void handleExportPlugin(selected)}
              >
                <Download size={15} /> 复制清单
              </button>
              {!selected.builtIn && (
                <button
                  type="button"
                  className="aura-secondary text-danger"
                  onClick={() => setDeleteTarget(selected)}
                >
                  <Trash2 size={15} /> 删除
                </button>
              )}
            </div>
          </div>
        ) : creating ? (
          /* 新建声明式插件 */
          <div className="space-y-3.5">
            <label className="block space-y-1 text-subhead text-fg/70">
              <span>插件名称</span>
              <input
                className="aura-field"
                placeholder="例如：代码架构师规则 / 英语教练"
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
              />
            </label>
            <label className="block space-y-1 text-subhead text-fg/70">
              <span>简介</span>
              <input
                className="aura-field"
                placeholder="一句话描述用途"
                value={draftDesc}
                onChange={(e) => setDraftDesc(e.target.value)}
              />
            </label>
            <div className="space-y-1 text-subhead text-fg/70">
              <span>分类</span>
              <AuraSelectField
                title="插件分类"
                value={draftCategory}
                reduceMotion={reduceMotion}
                options={[
                  { value: 'prompt', label: '规则增强' },
                  { value: 'workflow', label: '快捷指令' },
                  { value: 'relay', label: '接口守护' },
                  { value: 'tool', label: '扩展工具' }
                ]}
                onChange={setDraftCategory}
              />
            </div>
            <label className="block space-y-1 text-subhead text-fg/70">
              <span>附加系统规则（可选）</span>
              <textarea
                rows={4}
                className="aura-field"
                placeholder="启用后自动注入到对话提示词中…"
                value={draftPromptAppend}
                onChange={(e) => setDraftPromptAppend(e.target.value)}
              />
            </label>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <label className="block space-y-1 text-subhead text-fg/70">
                <span>快捷指令（可选）</span>
                <input
                  className="aura-field"
                  placeholder="例如：/review"
                  value={draftSlashCmd}
                  onChange={(e) => setDraftSlashCmd(e.target.value)}
                />
              </label>
              <label className="block space-y-1 text-subhead text-fg/70">
                <span>指令模板（用 {'{{input}}'} 承接输入）</span>
                <input
                  className="aura-field"
                  placeholder="帮我审查以下内容：{{input}}"
                  value={draftSlashTemplate}
                  onChange={(e) => setDraftSlashTemplate(e.target.value)}
                />
              </label>
            </div>
            <div className="grid grid-cols-2 gap-2.5 pt-2">
              <button type="button" className="aura-secondary" onClick={() => setCreating(false)}>
                取消
              </button>
              <button type="button" className="aura-primary" onClick={handleCreateCustom}>
                创建并启用
              </button>
            </div>
          </div>
        ) : importingJson ? (
          /* 粘贴或选择 JSON 导入 */
          <div className="space-y-3.5">
            <button
              type="button"
              className="aura-secondary w-full"
              onClick={() => fileRef.current?.click()}
            >
              <FileUp size={16} /> 从手机选择 .json 插件文件
            </button>
            <label className="block space-y-1.5 text-subhead text-fg/70">
              <span>或直接粘贴插件 JSON 清单</span>
              <textarea
                rows={7}
                className="aura-field font-mono text-caption"
                placeholder={'{\n  "id": "my-plugin",\n  "name": "我的扩展",\n  "hooks": { "systemPromptAppend": "..." }\n}'}
                value={rawJson}
                onChange={(e) => setRawJson(e.target.value)}
              />
            </label>
            <div className="grid grid-cols-2 gap-2.5">
              <button type="button" className="aura-secondary" onClick={() => setImportingJson(false)}>
                返回
              </button>
              <button
                type="button"
                className="aura-primary"
                disabled={!rawJson.trim()}
                onClick={() => handleImportText(rawJson)}
              >
                校验并安装
              </button>
            </div>
          </div>
        ) : (
          /* 插件总览列表 */
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="aura-secondary flex-1 min-h-10 text-subhead"
                onClick={() => { setNotice(''); setImportingJson(true); }}
              >
                <FileUp size={15} /> 导入插件
              </button>
              <button
                type="button"
                className="aura-primary flex-1 min-h-10 text-subhead"
                onClick={() => { setNotice(''); setCreating(true); }}
              >
                <Plus size={15} /> 新建插件
              </button>
            </div>

            <div className="aura-group divide-y divide-hairline">
              {plugins.map((plugin) => {
                const activeRuleCount = plugin.ruleSets?.filter((r) => r.enabled).length ?? 0;
                const hasError = Boolean(runtimeErrors[plugin.id]);
                return (
                  <div key={plugin.id} className="flex items-center gap-2 px-4 py-3.5">
                    <button
                      type="button"
                      onClick={() => { setNotice(''); setSelectedId(plugin.id); }}
                      className="flex min-w-0 flex-1 items-start gap-3 text-left"
                    >
                      <span className="mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-full bg-s2">
                        <CategoryIcon category={plugin.category} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                          <span className="text-callout font-medium text-fg/90">{plugin.name}</span>
                          {activeRuleCount > 0 && plugin.enabled ? (
                            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-s2 px-2 py-0.5 text-[11px] text-fg/70">
                              <span className="h-1.5 w-1.5 rounded-full bg-accent" />
                              {activeRuleCount} 条规则
                            </span>
                          ) : plugin.builtIn ? (
                            <span className="shrink-0 rounded-full bg-s2 px-2 py-0.5 text-[11px] text-fg/55">内置</span>
                          ) : null}
                        </span>
                        <span className="mt-0.5 line-clamp-2 block text-caption text-fg/55">
                          {hasError ? `已隔离异常：${runtimeErrors[plugin.id]}` : plugin.description}
                        </span>
                      </span>
                      <ChevronRight size={16} className="mt-2 shrink-0 text-fg/40" />
                    </button>

                    <input
                      type="checkbox"
                      role="switch"
                      aria-label={`开关 ${plugin.name}`}
                      checked={plugin.enabled}
                      onChange={(e) => updateOne(plugin.id, (p) => ({ ...p, enabled: e.target.checked }))}
                      className="aura-switch"
                    />
                  </div>
                );
              })}
            </div>

            <p className="flex items-center justify-center gap-1.5 px-2 text-center text-caption text-fg/50">
              <Sparkles size={13} className="shrink-0" />
              <span>插件均在独立异常边界内运行，绝不访问加密密钥</span>
            </p>
          </div>
        )}

        {notice && (
          <p role="status" className="mt-3 flex items-center gap-1.5 text-caption text-fg/65">
            <SlidersHorizontal size={13} className="shrink-0" />
            <span>{notice}</span>
          </p>
        )}
      </SpringModalSheet>

      <AuraConfirmSheet
        open={Boolean(deleteTarget)}
        title="删除插件"
        message={`确定删除自定义插件「${deleteTarget?.name || ''}」吗？`}
        confirmLabel="删除"
        danger
        reduceMotion={reduceMotion}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => {
          if (deleteTarget) {
            onUpdatePlugins(plugins.filter((p) => p.id !== deleteTarget.id));
            setSelectedId(null);
            setDeleteTarget(null);
          }
        }}
      />
    </>
  );
}
