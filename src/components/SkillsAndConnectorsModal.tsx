import React, { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import {
  CalendarDays,
  CheckCircle2,
  FileUp,
  Globe,
  Loader2,
  Mail,
  Plug,
  Plus,
  Trash2
} from 'lucide-react';
import type { AppSettings, McpServerConfig, SkillDefinition } from '../types';
import { auraBridge } from '../bridge/auraNative';
import { SpringModalSheet } from './SpringModalSheet';

interface SkillsAndConnectorsModalProps {
  open: boolean;
  settings: AppSettings;
  skills: SkillDefinition[];
  mcpServers: McpServerConfig[];
  onUpdateSettings: (next: AppSettings) => void;
  onUpdateSkills: (next: SkillDefinition[]) => void;
  onUpdateMcpServers: (next: McpServerConfig[]) => void;
  onEmailStatusChanged: (configured: boolean) => void;
  onClose: () => void;
}

export const SkillsAndConnectorsModal: React.FC<SkillsAndConnectorsModalProps> = ({
  open,
  settings,
  skills,
  mcpServers,
  onUpdateSettings,
  onUpdateSkills,
  onUpdateMcpServers,
  onEmailStatusChanged,
  onClose
}) => {
  const [tab, setTab] = useState<'connectors' | 'skills' | 'mcp'>('connectors');

  const [emailAddr, setEmailAddr] = useState('');
  const [appPassword, setAppPassword] = useState('');
  const [savedEmailMask, setSavedEmailMask] = useState('');
  const [hasSavedPwd, setHasSavedPwd] = useState(false);
  const [testingEmail, setTestingEmail] = useState(false);
  const [emailFeedback, setEmailFeedback] = useState<{ ok: boolean; msg: string } | null>(null);

  const [creatingSkill, setCreatingSkill] = useState(false);
  const [skillName, setSkillName] = useState('');
  const [skillDesc, setSkillDesc] = useState('');
  const [skillBody, setSkillBody] = useState('');
  const skillFileRef = useRef<HTMLInputElement | null>(null);

  const [addingMcp, setAddingMcp] = useState(false);
  const [mcpName, setMcpName] = useState('');
  const [mcpUrl, setMcpUrl] = useState('');
  const [mcpToken, setMcpToken] = useState('');
  const [syncingMcpId, setSyncingMcpId] = useState<string | null>(null);
  const [mcpError, setMcpError] = useState('');

  useEffect(() => {
    if (!open) return;
    setEmailFeedback(null);
    setMcpError('');
    void auraBridge.getEmailConfig().then((cfg) => {
      try {
        const meta = JSON.parse(cfg.metaJson || '{}');
        setEmailAddr(meta.email || '');
      } catch {
        setEmailAddr('');
      }
      setHasSavedPwd(cfg.hasPassword);
      setSavedEmailMask(cfg.maskedPassword || '');
    });
  }, [open]);

  const handleSaveAndTestEmail = async () => {
    const cleanEmail = emailAddr.trim();
    if (!cleanEmail) {
      setEmailFeedback({ ok: false, msg: '请填写邮箱地址' });
      return;
    }
    if (!appPassword.trim() && !hasSavedPwd) {
      setEmailFeedback({ ok: false, msg: '请填入应用专用密码或授权码' });
      return;
    }
    setTestingEmail(true);
    setEmailFeedback(null);
    try {
      await auraBridge.saveEmailConfig({
        email: cleanEmail,
        appPassword: appPassword.trim() || undefined
      });
      const res = await auraBridge.testEmailConnection({
        email: cleanEmail,
        appPassword: appPassword.trim() || undefined
      });
      setHasSavedPwd(true);
      setAppPassword('');
      onEmailStatusChanged(true);
      setEmailFeedback({ ok: true, msg: res.message });
    } catch (e) {
      setEmailFeedback({ ok: false, msg: (e as Error).message });
    } finally {
      setTestingEmail(false);
    }
  };

  const handleImportSkillMd = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const raw = await file.text();
    let parsedName = file.name.replace(/\.md$/i, '');
    let parsedDesc = '本地导入的技能';
    let body = raw.trim();

    const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
    if (fmMatch) {
      const fm = fmMatch[1];
      body = fmMatch[2].trim();
      const nMatch = fm.match(/^name:\s*(.+)$/m);
      const dMatch = fm.match(/^description:\s*(.+)$/m);
      if (nMatch?.[1]) parsedName = nMatch[1].trim().replace(/^['"]|['"]$/g, '');
      if (dMatch?.[1]) parsedDesc = dMatch[1].trim().replace(/^['"]|['"]$/g, '');
    }

    const newSkill: SkillDefinition = {
      id: `skill_${Date.now()}`,
      name: parsedName,
      description: parsedDesc.slice(0, 120),
      instructions: body.slice(0, 12000),
      enabled: true,
      createdAt: Date.now()
    };
    onUpdateSkills([...skills, newSkill]);
  };

  const handleCreateCustomSkill = () => {
    if (!skillName.trim() || !skillBody.trim()) return;
    const newSkill: SkillDefinition = {
      id: `skill_${Date.now()}`,
      name: skillName.trim(),
      description: skillDesc.trim() || '自定义技能',
      instructions: skillBody.trim(),
      enabled: true,
      createdAt: Date.now()
    };
    onUpdateSkills([...skills, newSkill]);
    setSkillName('');
    setSkillDesc('');
    setSkillBody('');
    setCreatingSkill(false);
  };

  const handleAddAndDiscoverMcp = async () => {
    setMcpError('');
    const cleanUrl = mcpUrl.trim();
    if (!mcpName.trim() || !cleanUrl) {
      setMcpError('请填写服务名称与地址');
      return;
    }
    const id = `mcp_${Date.now()}`;
    setSyncingMcpId(id);
    try {
      if (mcpToken.trim()) {
        await auraBridge.saveApiKey(`mcp_${id}`, mcpToken.trim());
      }
      const rpcList = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };
      const res = await auraBridge.callMcpServer({
        serverId: id,
        serverUrl: cleanUrl,
        tempToken: mcpToken.trim() || undefined,
        rpcBodyJson: JSON.stringify(rpcList)
      });
      if (!res.ok) {
        throw new Error(`服务返回 HTTP ${res.statusCode}`);
      }
      const parsed = JSON.parse(res.body || '{}');
      const remoteTools = Array.isArray(parsed?.result?.tools)
        ? parsed.result.tools.map((t: Record<string, unknown>) => ({
            name: String(t.name || ''),
            description: String(t.description || ''),
            inputSchema: (t.inputSchema as Record<string, unknown>) || { type: 'object' }
          }))
        : [];

      const srv: McpServerConfig = {
        id,
        name: mcpName.trim(),
        url: cleanUrl,
        enabled: true,
        hasToken: Boolean(mcpToken.trim()),
        cachedTools: remoteTools
      };
      onUpdateMcpServers([...mcpServers, srv]);
      setMcpName('');
      setMcpUrl('');
      setMcpToken('');
      setAddingMcp(false);
    } catch (e) {
      setMcpError((e as Error).message);
    } finally {
      setSyncingMcpId(null);
    }
  };

  return (
    <SpringModalSheet
      open={open}
      title="邮箱与技能"
      tall
      maxWidthClass="sm:max-w-xl"
      reduceMotion={settings.reduceMotion}
      onClose={onClose}
    >
      <div className="space-y-4">
        {/* 顶部三栏分段胶囊 */}
        <div className="grid grid-cols-3 rounded-[12px] bg-s2 p-1">
          {(
            [
              { id: 'connectors', label: '连接' },
              { id: 'skills', label: '技能包' },
              { id: 'mcp', label: 'MCP' }
            ] as const
          ).map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`relative min-h-9 rounded-[9px] text-subhead transition-colors ${
                  active ? 'text-fg font-semibold' : 'text-fg/55'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="skills-modal-tab-pill"
                    transition={{ type: 'spring', stiffness: 460, damping: 36 }}
                    className="absolute inset-0 rounded-[9px] bg-s1 shadow-sm"
                  />
                )}
                <span className="relative z-10">{item.label}</span>
              </button>
            );
          })}
        </div>

        {/* Tab 1：邮箱、联网与日程 */}
        {tab === 'connectors' && (
          <div className="space-y-4">
            <div className="aura-card space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <span className="grid h-8 w-8 place-items-center rounded-full bg-s2 text-fg/75">
                    <Mail size={16} />
                  </span>
                  <span className="text-callout font-semibold">邮箱</span>
                </div>
                <input
                  type="checkbox"
                  role="switch"
                  aria-label="启用邮箱"
                  checked={settings.enableEmailTools}
                  onChange={(e) => onUpdateSettings({ ...settings, enableEmailTools: e.target.checked })}
                  className="aura-switch"
                />
              </div>

              <div className="space-y-2.5">
                <input
                  type="email"
                  value={emailAddr}
                  onChange={(e) => setEmailAddr(e.target.value)}
                  placeholder="邮箱地址（如 name@gmail.com）"
                  className="aura-field min-h-[44px]"
                />
                <input
                  type="password"
                  value={appPassword}
                  onChange={(e) => setAppPassword(e.target.value)}
                  placeholder={hasSavedPwd ? `已加密保存 (${savedEmailMask})，留空保持不变` : '应用专用密码或授权码'}
                  className="aura-field min-h-[44px]"
                />
              </div>

              <details className="text-caption text-fg/55">
                <summary className="cursor-pointer select-none py-1 text-fg/65">如何获取 Gmail 应用专用密码？</summary>
                <p className="mt-1.5 rounded-sm bg-s2/75 p-2.5 leading-relaxed">
                  打开 Google 账号安全性 → 开启两步验证 → 搜索「应用专用密码」生成 16 位字母填入即可。也支持 QQ / 163 / Outlook 授权码。
                </p>
              </details>

              <div className="flex items-center justify-between gap-2 pt-1">
                {emailFeedback ? (
                  <span className={`text-caption flex-1 ${emailFeedback.ok ? 'text-success' : 'text-danger'}`}>
                    {emailFeedback.msg}
                  </span>
                ) : (
                  <span className="text-caption text-fg/55">
                    {hasSavedPwd ? '已绑定并加密保存' : '尚未绑定'}
                  </span>
                )}

                <button
                  type="button"
                  disabled={testingEmail}
                  onClick={() => void handleSaveAndTestEmail()}
                  className="aura-primary min-h-10 px-4 text-subhead"
                >
                  {testingEmail ? <Loader2 size={15} className="animate-spin" /> : <CheckCircle2 size={15} />}
                  <span>保存并测试</span>
                </button>
              </div>
            </div>

            <div className="aura-group divide-y divide-hairline">
              <label className="aura-row">
                <span className="flex min-w-0 items-center gap-3">
                  <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-s2 text-fg/75">
                    <Globe size={16} />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-callout font-medium">联网搜索与读网页</span>
                    <span className="block text-caption text-fg/55">自动查询最新资讯或阅读发来的链接</span>
                  </span>
                </span>
                <input
                  type="checkbox"
                  role="switch"
                  checked={settings.enableWebTools}
                  onChange={(e) => onUpdateSettings({ ...settings, enableWebTools: e.target.checked })}
                  className="aura-switch"
                />
              </label>

              <label className="aura-row">
                <span className="flex min-w-0 items-center gap-3">
                  <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-s2 text-fg/75">
                    <CalendarDays size={16} />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-callout font-medium">系统日历与闹钟</span>
                    <span className="block text-caption text-fg/55">对话中一键创建日程确认卡和提醒</span>
                  </span>
                </span>
                <input
                  type="checkbox"
                  role="switch"
                  checked={settings.enableCalendarTools}
                  onChange={(e) => onUpdateSettings({ ...settings, enableCalendarTools: e.target.checked })}
                  className="aura-switch"
                />
              </label>
            </div>
          </div>
        )}

        {/* Tab 2：SKILL.md 技能包 */}
        {tab === 'skills' && (
          <div className="space-y-3.5">
            <input
              ref={skillFileRef}
              type="file"
              accept=".md,.txt,text/markdown,text/plain"
              onChange={(e) => void handleImportSkillMd(e)}
              className="hidden"
            />
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => skillFileRef.current?.click()}
                className="aura-secondary flex-1 min-h-10 text-subhead"
              >
                <FileUp size={15} />
                <span>导入 SKILL.md</span>
              </button>
              <button
                type="button"
                onClick={() => setCreatingSkill((v) => !v)}
                className="aura-primary flex-1 min-h-10 text-subhead"
              >
                <Plus size={15} />
                <span>新建技能</span>
              </button>
            </div>

            {creatingSkill && (
              <div className="aura-card space-y-2.5">
                <input
                  type="text"
                  value={skillName}
                  onChange={(e) => setSkillName(e.target.value)}
                  placeholder="技能名称（如：合同审阅 / 英语陪练）"
                  className="aura-field"
                />
                <input
                  type="text"
                  value={skillDesc}
                  onChange={(e) => setSkillDesc(e.target.value)}
                  placeholder="简短说明"
                  className="aura-field"
                />
                <textarea
                  rows={4}
                  value={skillBody}
                  onChange={(e) => setSkillBody(e.target.value)}
                  placeholder="编写技能步骤与规范…"
                  className="aura-field"
                />
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setCreatingSkill(false)} className="aura-secondary min-h-9 px-3.5 text-subhead">
                    取消
                  </button>
                  <button type="button" onClick={handleCreateCustomSkill} className="aura-primary min-h-9 px-4 text-subhead">
                    添加
                  </button>
                </div>
              </div>
            )}

            <div className="aura-group divide-y divide-hairline">
              {skills.map((sk) => (
                <div key={sk.id} className="flex items-start justify-between gap-3 px-4 py-3.5">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-callout font-medium text-fg/90">
                      <span>{sk.name}</span>
                      {sk.builtIn && (
                        <span className="rounded-full bg-s2 px-2 py-0.5 text-[10px] text-fg/55">内置</span>
                      )}
                    </div>
                    <p className="mt-0.5 text-caption leading-relaxed text-fg/60">{sk.description}</p>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {!sk.builtIn && (
                      <button
                        type="button"
                        aria-label="删除技能"
                        onClick={() => onUpdateSkills(skills.filter((s) => s.id !== sk.id))}
                        className="aura-icon h-9 w-9 text-fg/55 hover:text-danger"
                      >
                        <Trash2 size={16} />
                      </button>
                    )}
                    <input
                      type="checkbox"
                      role="switch"
                      aria-label={`开关 ${sk.name}`}
                      checked={sk.enabled}
                      onChange={(e) =>
                        onUpdateSkills(skills.map((s) => (s.id === sk.id ? { ...s, enabled: e.target.checked } : s)))
                      }
                      className="aura-switch"
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Tab 3：MCP 扩展 */}
        {tab === 'mcp' && (
          <div className="space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <p className="text-caption text-fg/60">连接远程 MCP 工具服务，拓展外部应用能力</p>
              <button
                type="button"
                onClick={() => setAddingMcp((v) => !v)}
                className="aura-primary min-h-9 shrink-0 px-3.5 text-subhead"
              >
                <Plus size={15} />
                <span>添加</span>
              </button>
            </div>

            {addingMcp && (
              <div className="aura-card space-y-2.5">
                <input
                  type="text"
                  value={mcpName}
                  onChange={(e) => setMcpName(e.target.value)}
                  placeholder="服务名称（如：Notion / GitHub）"
                  className="aura-field"
                />
                <input
                  type="url"
                  value={mcpUrl}
                  onChange={(e) => setMcpUrl(e.target.value)}
                  placeholder="https://mcp.example.com/mcp"
                  className="aura-field"
                />
                <input
                  type="password"
                  value={mcpToken}
                  onChange={(e) => setMcpToken(e.target.value)}
                  placeholder="鉴权密钥（可选，仅存本机加密库）"
                  className="aura-field"
                />
                {mcpError && <p className="text-caption text-danger">{mcpError}</p>}
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setAddingMcp(false)} className="aura-secondary min-h-9 px-3.5 text-subhead">
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(syncingMcpId)}
                    onClick={() => void handleAddAndDiscoverMcp()}
                    className="aura-primary min-h-9 px-4 text-subhead"
                  >
                    {syncingMcpId && <Loader2 size={14} className="animate-spin" />}
                    <span>连接</span>
                  </button>
                </div>
              </div>
            )}

            {mcpServers.length === 0 ? (
              <div className="aura-card py-10 text-center text-subhead text-fg/55">
                还没有外部 MCP 服务
              </div>
            ) : (
              <div className="aura-group divide-y divide-hairline">
                {mcpServers.map((srv) => (
                  <div key={srv.id} className="flex items-center justify-between gap-3 px-4 py-3.5">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 text-callout font-medium">
                        <Plug size={15} className="shrink-0 text-fg/60" />
                        <span className="truncate">{srv.name}</span>
                      </div>
                      <div className="mt-0.5 truncate text-caption text-fg/55">
                        {srv.cachedTools?.length || 0} 个工具 · {srv.url}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        aria-label="删除 MCP 服务"
                        onClick={() => onUpdateMcpServers(mcpServers.filter((x) => x.id !== srv.id))}
                        className="aura-icon h-9 w-9 text-fg/55 hover:text-danger"
                      >
                        <Trash2 size={16} />
                      </button>
                      <input
                        type="checkbox"
                        role="switch"
                        aria-label={`开关 ${srv.name}`}
                        checked={srv.enabled}
                        onChange={(e) =>
                          onUpdateMcpServers(
                            mcpServers.map((x) => (x.id === srv.id ? { ...x, enabled: e.target.checked } : x))
                          )
                        }
                        className="aura-switch"
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </SpringModalSheet>
  );
};
