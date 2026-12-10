import React, { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import {
  CheckCircle2,
  FileUp,
  Globe,
  Loader2,
  Mail,
  Plug,
  Plus,
  Sparkles,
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

  // 邮箱连接状态
  const [emailAddr, setEmailAddr] = useState('');
  const [appPassword, setAppPassword] = useState('');
  const [savedEmailMask, setSavedEmailMask] = useState('');
  const [hasSavedPwd, setHasSavedPwd] = useState(false);
  const [testingEmail, setTestingEmail] = useState(false);
  const [emailFeedback, setEmailFeedback] = useState<{ ok: boolean; msg: string } | null>(null);

  // 新建自定义 Skill 状态
  const [creatingSkill, setCreatingSkill] = useState(false);
  const [skillName, setSkillName] = useState('');
  const [skillDesc, setSkillDesc] = useState('');
  const [skillBody, setSkillBody] = useState('');
  const skillFileRef = useRef<HTMLInputElement | null>(null);

  // 新建 MCP 服务状态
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
      setEmailFeedback({ ok: false, msg: '请填写你的邮箱地址（如 xxx@gmail.com）' });
      return;
    }
    if (!appPassword.trim() && !hasSavedPwd) {
      setEmailFeedback({ ok: false, msg: '请粘贴 16 位应用专用密码或邮箱授权码' });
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

  // 导入本地 SKILL.md 文件（自动解析 YAML frontmatter 中的 name / description）
  const handleImportSkillMd = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const raw = await file.text();
    let parsedName = file.name.replace(/\.md$/i, '');
    let parsedDesc = '从本地导入的自定义技能';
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
      description: skillDesc.trim() || '自定义工作流技能',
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
      setMcpError('请填写服务名称与 MCP Streamable-HTTP URL');
      return;
    }
    const id = `mcp_${Date.now()}`;
    setSyncingMcpId(id);
    try {
      if (mcpToken.trim()) {
        await auraBridge.saveApiKey(`mcp_${id}`, mcpToken.trim());
      }
      const rpcList = {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: {}
      };
      const res = await auraBridge.callMcpServer({
        serverId: id,
        serverUrl: cleanUrl,
        tempToken: mcpToken.trim() || undefined,
        rpcBodyJson: JSON.stringify(rpcList)
      });
      if (!res.ok) {
        throw new Error(`MCP 服务返回 HTTP ${res.statusCode}`);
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
      title="外部连接与 Skill 技能中心"
      subtitle="连接 Gmail 邮箱、联网搜索、系统日历、SKILL.md 与 MCP 生态"
      maxWidthClass="sm:max-w-2xl"
      reduceMotion={settings.reduceMotion}
      onClose={onClose}
    >
      <div className="space-y-4">
        {/* 顶部三栏弹簧胶囊切换 */}
        <div className="grid grid-cols-3 p-1 rounded-2xl bg-[#F4F4F4] dark:bg-[#222222]">
          {(
            [
              { id: 'connectors', label: '内置连接器' },
              { id: 'skills', label: 'SKILL 技能包' },
              { id: 'mcp', label: 'MCP 扩展' }
            ] as const
          ).map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`relative min-h-[40px] rounded-xl text-xs font-semibold transition-colors ${
                  active
                    ? 'text-[#0D0D0D] dark:text-white'
                    : 'text-fg/65'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="skills-modal-tab-pill"
                    transition={{ type: 'spring', stiffness: 450, damping: 35 }}
                    className="absolute inset-0 rounded-xl bg-white dark:bg-[#333333] shadow-sm"
                  />
                )}
                <span className="relative z-10">{item.label}</span>
              </button>
            );
          })}
        </div>

        {/* Tab 1：Gmail 邮箱、联网搜索、系统日历 */}
        {tab === 'connectors' && (
          <div className="space-y-4">
            {/* Gmail / 通用邮箱加密直连卡片 */}
            <div className="rounded-2xl p-4 bg-[#F9F9F9] dark:bg-[#1E1E1E] border border-neutral-200/80 dark:border-neutral-800 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Mail className="w-4 h-4" />
                  <span className="text-sm font-semibold">
                    邮箱
                  </span>
                </div>
                <input
                  type="checkbox" role="switch"
                  checked={settings.enableEmailTools}
                  onChange={(e) =>
                    onUpdateSettings({ ...settings, enableEmailTools: e.target.checked })
                  }
                  className="aura-switch"
                />
              </div>



              <div className="space-y-2">
                <input
                  type="email"
                  value={emailAddr}
                  onChange={(e) => setEmailAddr(e.target.value)}
                  placeholder="邮箱地址（如 yourname@gmail.com）"
                  className="w-full min-h-[44px] px-3.5 rounded-xl bg-white dark:bg-[#141414] border border-neutral-200 dark:border-neutral-800 text-xs outline-none"
                />
                <input
                  type="password"
                  value={appPassword}
                  onChange={(e) => setAppPassword(e.target.value)}
                  placeholder={
                    hasSavedPwd
                      ? `已加密保存密码 (${savedEmailMask})，留空保持不变`
                      : '谷歌 16 位「应用专用密码」或国内邮箱授权码'
                  }
                  className="w-full min-h-[44px] px-3.5 rounded-xl bg-white dark:bg-[#141414] border border-neutral-200 dark:border-neutral-800 text-xs outline-none"
                />
              </div>

              <div className="text-[11px] text-fg/65 bg-[#F1F1F1] dark:bg-[#161616] rounded-xl p-2.5 leading-relaxed">
                Gmail 获取 16 位专用密码方法：打开 Google 账号设置 → 安全性 → 开启「两步验证」→ 搜索「应用专用密码 (App Passwords)」生成一串 16 位字母填入即可。
              </div>

              <div className="flex items-center justify-between gap-2 pt-1">
                {emailFeedback ? (
                  <span
                    className={`text-xs flex-1 ${
                      emailFeedback.ok
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-red-500'
                    }`}
                  >
                    {emailFeedback.msg}
                  </span>
                ) : (
                  <span className="text-[11px] text-fg/65">
                    {hasSavedPwd ? '当前已绑定邮箱密钥' : '尚未绑定'}
                  </span>
                )}

                <button
                  type="button"
                  disabled={testingEmail}
                  onClick={() => void handleSaveAndTestEmail()}
                  className="shrink-0 min-h-[42px] px-4 rounded-full bg-[#0D0D0D] text-white dark:bg-[#ECECEC] dark:text-[#0D0D0D] text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  {testingEmail ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  )}
                  <span>保存并测试收件箱</span>
                </button>
              </div>
            </div>

            {/* 联网搜索与日历开关 */}
            <label className="flex items-center justify-between gap-3 p-4 rounded-2xl bg-[#F9F9F9] dark:bg-[#1E1E1E] border border-neutral-200/80 dark:border-neutral-800">
              <div className="flex items-start gap-2.5">
                <Globe className="w-4 h-4 mt-0.5 shrink-0" />
                <div>
                  <div className="text-xs font-semibold">实时联网搜索与网页全文深读</div>
                  <div className="text-[11px] text-fg/65 mt-0.5">
                    允许 Aura 自动搜索实时信息或直接点开你发来的网页链接阅读全文
                  </div>
                </div>
              </div>
              <input
                type="checkbox" role="switch"
                checked={settings.enableWebTools}
                onChange={(e) =>
                  onUpdateSettings({ ...settings, enableWebTools: e.target.checked })
                }
                className="w-4 h-4 shrink-0 accent-[#0D0D0D] dark:accent-white"
              />
            </label>

            <label className="flex items-center justify-between gap-3 p-4 rounded-2xl bg-[#F9F9F9] dark:bg-[#1E1E1E] border border-neutral-200/80 dark:border-neutral-800">
              <div className="flex items-start gap-2.5">
                <Sparkles className="w-4 h-4 mt-0.5 shrink-0" />
                <div>
                  <div className="text-xs font-semibold">系统日历日程联动</div>
                  <div className="text-[11px] text-fg/65 mt-0.5">
                    对话中一句话生成日程确认卡，点击直接写入平板/手机自带日历提醒
                  </div>
                </div>
              </div>
              <input
                type="checkbox" role="switch"
                checked={settings.enableCalendarTools}
                onChange={(e) =>
                  onUpdateSettings({ ...settings, enableCalendarTools: e.target.checked })
                }
                className="w-4 h-4 shrink-0 accent-[#0D0D0D] dark:accent-white"
              />
            </label>
          </div>
        )}

        {/* Tab 2：SKILL.md 技能包管理 */}
        {tab === 'skills' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-fg/65">
                开启的技能规范会自动挂载给 Aura，兼容社区标准 `SKILL.md` 文件导入
              </p>
              <div className="flex items-center gap-2">
                <input
                  ref={skillFileRef}
                  type="file"
                  accept=".md,.txt,text/markdown,text/plain"
                  onChange={(e) => void handleImportSkillMd(e)}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => skillFileRef.current?.click()}
                  className="min-h-[38px] px-3 rounded-full bg-s2 text-xs font-medium inline-flex items-center gap-1.5"
                >
                  <FileUp className="w-3.5 h-3.5" />
                  <span>导入 SKILL.md</span>
                </button>
                <button
                  type="button"
                  onClick={() => setCreatingSkill((v) => !v)}
                  className="min-h-[38px] px-3.5 rounded-full bg-[#0D0D0D] text-white dark:bg-[#ECECEC] dark:text-[#0D0D0D] text-xs font-semibold inline-flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>新建技能</span>
                </button>
              </div>
            </div>

            {creatingSkill && (
              <div className="rounded-2xl p-3.5 bg-[#F9F9F9] dark:bg-[#202020] border border-neutral-200 dark:border-neutral-800 space-y-2.5">
                <input
                  type="text"
                  value={skillName}
                  onChange={(e) => setSkillName(e.target.value)}
                  placeholder="技能名称（如：合同排雷专家 / 英语口语陪练）"
                  className="w-full min-h-[40px] px-3 rounded-xl bg-white dark:bg-[#141414] text-xs outline-none border border-neutral-200 dark:border-neutral-700"
                />
                <input
                  type="text"
                  value={skillDesc}
                  onChange={(e) => setSkillDesc(e.target.value)}
                  placeholder="简短用途说明"
                  className="w-full min-h-[40px] px-3 rounded-xl bg-white dark:bg-[#141414] text-xs outline-none border border-neutral-200 dark:border-neutral-700"
                />
                <textarea
                  rows={4}
                  value={skillBody}
                  onChange={(e) => setSkillBody(e.target.value)}
                  placeholder="粘贴或编写该技能的执行步骤与规则…"
                  className="w-full p-3 rounded-xl bg-white dark:bg-[#141414] text-xs outline-none border border-neutral-200 dark:border-neutral-700 resize-none"
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setCreatingSkill(false)}
                    className="min-h-[36px] px-3 rounded-full text-xs border border-neutral-300 dark:border-neutral-700"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={handleCreateCustomSkill}
                    className="min-h-[36px] px-4 rounded-full bg-[#0D0D0D] text-white dark:bg-[#ECECEC] dark:text-[#0D0D0D] text-xs font-semibold"
                  >
                    添加技能
                  </button>
                </div>
              </div>
            )}

            <div className="space-y-2">
              {skills.map((sk) => (
                <div
                  key={sk.id}
                  className="rounded-2xl p-3.5 bg-[#F9F9F9] dark:bg-[#1E1E1E] border border-neutral-200/70 dark:border-neutral-800 flex items-start justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold flex items-center gap-2">
                      <span>{sk.name}</span>
                      {sk.builtIn && (
                        <span className="px-1.5 py-0.5 rounded bg-neutral-200/80 dark:bg-neutral-800 text-[10px] font-normal">
                          内置
                        </span>
                      )}
                    </div>
                    <p className="text-[11.5px] text-fg/65 mt-1 leading-relaxed">
                      {sk.description}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {!sk.builtIn && (
                      <button
                        type="button"
                        onClick={() => onUpdateSkills(skills.filter((s) => s.id !== sk.id))}
                        className="p-1.5 text-[#676767] hover:text-red-500"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                    <input
                      type="checkbox" role="switch"
                      checked={sk.enabled}
                      onChange={(e) =>
                        onUpdateSkills(
                          skills.map((s) =>
                            s.id === sk.id ? { ...s, enabled: e.target.checked } : s
                          )
                        )
                      }
                      className="aura-switch"
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Tab 3：外部 MCP 服务连接器 */}
        {tab === 'mcp' && (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs text-fg/65">
                支持标准 Streamable-HTTP MCP 端点（如 Composio / Zapier MCP / 自建服务，可用于 OAuth 方式连接 Google Workspace、Notion、GitHub 等）
              </p>
              <button
                type="button"
                onClick={() => setAddingMcp((v) => !v)}
                className="shrink-0 min-h-[38px] px-3.5 rounded-full bg-[#0D0D0D] text-white dark:bg-[#ECECEC] dark:text-[#0D0D0D] text-xs font-semibold inline-flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>添加 MCP</span>
              </button>
            </div>

            {addingMcp && (
              <div className="rounded-2xl p-3.5 bg-[#F9F9F9] dark:bg-[#202020] border border-neutral-200 dark:border-neutral-800 space-y-2.5">
                <input
                  type="text"
                  value={mcpName}
                  onChange={(e) => setMcpName(e.target.value)}
                  placeholder="连接名称（如：Notion / Google Calendar MCP）"
                  className="w-full min-h-[40px] px-3 rounded-xl bg-white dark:bg-[#141414] text-xs outline-none border border-neutral-200 dark:border-neutral-700"
                />
                <input
                  type="url"
                  value={mcpUrl}
                  onChange={(e) => setMcpUrl(e.target.value)}
                  placeholder="https://mcp.example.com/mcp"
                  className="w-full min-h-[40px] px-3 rounded-xl bg-white dark:bg-[#141414] text-xs outline-none border border-neutral-200 dark:border-neutral-700"
                />
                <input
                  type="password"
                  value={mcpToken}
                  onChange={(e) => setMcpToken(e.target.value)}
                  placeholder="可选：Bearer 鉴权密钥（将存入本机 Keystore）"
                  className="w-full min-h-[40px] px-3 rounded-xl bg-white dark:bg-[#141414] text-xs outline-none border border-neutral-200 dark:border-neutral-700"
                />
                {mcpError && <p className="text-xs text-red-500">{mcpError}</p>}
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setAddingMcp(false)}
                    className="min-h-[38px] px-3 rounded-full text-xs border border-neutral-300 dark:border-neutral-700"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(syncingMcpId)}
                    onClick={() => void handleAddAndDiscoverMcp()}
                    className="min-h-[38px] px-4 rounded-full bg-[#0D0D0D] text-white dark:bg-[#ECECEC] dark:text-[#0D0D0D] text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    {syncingMcpId && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>连接并拉取工具</span>
                  </button>
                </div>
              </div>
            )}

            {mcpServers.length === 0 ? (
              <div className="py-10 text-center text-xs text-fg/65">
                暂未添加外部 MCP 服务。点击右上角「添加 MCP」即可扩展任意第三方工具。
              </div>
            ) : (
              <div className="space-y-2">
                {mcpServers.map((srv) => (
                  <div
                    key={srv.id}
                    className="rounded-2xl p-3.5 bg-[#F9F9F9] dark:bg-[#1E1E1E] border border-neutral-200/70 dark:border-neutral-800 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold flex items-center gap-1.5">
                        <Plug className="w-3.5 h-3.5" />
                        <span>{srv.name}</span>
                      </div>
                      <div className="text-[11px] text-fg/65 truncate mt-0.5">
                        已发现 {srv.cachedTools?.length || 0} 个工具 · {srv.url}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateMcpServers(mcpServers.filter((x) => x.id !== srv.id))
                        }
                        className="p-1.5 text-[#676767] hover:text-red-500"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                      <input
                        type="checkbox" role="switch"
                        checked={srv.enabled}
                        onChange={(e) =>
                          onUpdateMcpServers(
                            mcpServers.map((x) =>
                              x.id === srv.id ? { ...x, enabled: e.target.checked } : x
                            )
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
