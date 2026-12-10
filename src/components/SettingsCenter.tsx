import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ChevronDown, ChevronRight, UserRound, X } from 'lucide-react';
import { motion } from 'framer-motion';
import type { AppSettings, DailyBudgetStats, ProviderConfig } from '../types';
import { auraBridge, type SystemAccess, type SystemAccessState, type SystemPermissions } from '../bridge/auraNative';
import { normalizeUserName } from '../utils/urlAndPrompts';

export function SettingRow({ label, value, onClick, danger, disabled }: {
  label: string; value?: ReactNode; onClick: () => void; danger?: boolean; disabled?: boolean;
}) {
  return <button type="button" onClick={onClick} disabled={disabled}
    className={'aura-row flex-wrap gap-y-1 active:bg-fg/[.05] disabled:opacity-45 ' + (danger ? 'text-danger' : '')}>
    <span className="min-w-0 break-words">{label}</span>
    <span className="ml-auto flex min-w-0 max-w-full items-center gap-1 text-right text-callout text-fg/55">
      {value !== undefined && <span className="min-w-0 truncate">{value}</span>}
      <ChevronRight size={16} className="shrink-0 opacity-65" />
    </span>
  </button>;
}

export function ToggleRow({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return <label className="aura-row">
    <span>{label}</span><input type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)}
      className="aura-switch shrink-0" />
  </label>;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section>
    <h2 className="mb-2 px-4 text-subhead text-fg/50">{title}</h2>
    <div className="aura-group divide-y divide-line/[0.06]">{children}</div>
  </section>;
}

function Segmented<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: [T, string][]; onChange: (v: T) => void;
}) {
  const selectionId = useId();
  return <div className="aura-row flex-col items-stretch gap-2">
    <span>{label}</span><div role="group" aria-label={label} className="flex rounded-[10px] bg-fg/[.06] p-0.5">
      {options.map(([id, text]) => <button type="button" key={id} aria-pressed={value === id}
        className={'relative min-h-8 flex-1 rounded-lg px-2 text-subhead ' + (value === id ? 'text-canvas' : 'text-fg/70')}
        onClick={() => onChange(id)}>
        {value === id && <motion.span layoutId={selectionId} className="absolute inset-0 rounded-[8px] bg-fg/95"
          transition={{ type: 'spring', stiffness: 500, damping: 36 }} />}
        <span className="relative">{text}</span>
      </button>)}
    </div>
  </div>;
}

interface Props {
  open: boolean; settings: AppSettings; providers: ProviderConfig[]; budget: DailyBudgetStats;
  count: number; email: boolean; reduceMotion: boolean; initial?: 'voice' | 'data' | 'main';
  onUpdate: (patch: Partial<AppSettings>) => void; onClose: () => void; onOpenModel: (manage: boolean) => void;
  onOpenMemory: () => void; onOpenSkills: () => void; onEditRole: (section: 'avatar' | 'persona') => void;
  onRestored: () => Promise<void>; onDeleteChats: () => Promise<void>; onPickFile: () => void; busyWithChat: boolean;
}

export function SettingsCenter({
  open, settings, providers, budget, count, email, reduceMotion, initial = 'main', onUpdate, onClose,
  onOpenModel, onOpenMemory, onOpenSkills, onEditRole, onRestored, onDeleteChats, onPickFile, busyWithChat
}: Props) {
  const [page, setPage] = useState<string>(initial);
  const [status, setStatus] = useState('');
  const [running, setRunning] = useState(false);
  const [picked, setPicked] = useState(false);
  const [permissions, setPermissions] = useState<SystemPermissions | null>(null);
  const [nameDraft, setNameDraft] = useState('');
  const [previewing, setPreviewing] = useState(false);
  const previewId = useRef('');
  const previewName = useId();
  const [pack, setPack] = useState({ status: 'missing', progress: 0, sizeBytes: 53_517_430 });
  useEffect(() => {
    if (!open || page !== 'voice') return;
    let active = true;
    const check = () => void auraBridge.voicePackStatus().then((info) => { if (active) setPack(info); }).catch(() => {});
    check();
    let stopListening: (() => void) | undefined;
    void auraBridge.onTtsState((event) => {
      if (!active || !previewId.current || event.requestId !== previewId.current) return;
      if (!event.speaking) {
        previewId.current = '';
        setPreviewing(false);
      }
      if (event.error) setStatus(event.error);
    }).then((remove) => { if (active) stopListening = remove; else remove(); }).catch(() => {});
    const timer = window.setInterval(check, 500);
    return () => {
      active = false;
      window.clearInterval(timer);
      stopListening?.();
      if (previewId.current) {
        void auraBridge.stopSpeaking(previewId.current).catch(() => {});
        previewId.current = '';
        setPreviewing(false);
      }
    };
  }, [open, page]);
  useEffect(() => { if (open) { setPage(initial); setStatus(''); setPicked(false); } }, [open, initial]);
  useEffect(() => {
    if (!open || page !== 'calendar') return;
    let active = true;
    const refresh = () => {
      if (document.visibilityState === 'visible') {
        void auraBridge.systemPermissions().then((state) => { if (active) setPermissions(state); }).catch(() => {});
      }
    };
    refresh();
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      active = false;
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [open, page]);
  if (!open) return null;
  const go = (next: string) => { setStatus(''); setPicked(false); setPage(next); };
  const safe = async (doWork: () => Promise<void>) => {
    setRunning(true);
    setStatus('');
    try { await doWork(); }
    catch (e) { setStatus((e as Error).message); }
    finally { setRunning(false); }
  };
  const askAccess = (permission: SystemAccess) => {
    if (running || (permissions?.[permission] === 'granted' && permission !== 'notifications')) return;
    void safe(async () => setPermissions(await auraBridge.requestSystemAccess(permission)));
  };
  const accessLabel: Record<SystemAccessState, string> = {
    granted: '已授权', prompt: '点按授权', settings: '去系统设置', managed: '系统时钟管理', unavailable: '不可用'
  };
  const titles: Record<string, string> = {
    main: '设置', voice: '声音', data: '备份与恢复', image: '图片画质', budget: '每日用量上限',
    calls: '每日整理上限', organize: '整理用模型', clear: '清空对话', calendar: '日程与闹钟', profile: '我的名字'
  };

  return <motion.div role="dialog" aria-modal="true" aria-label={titles[page]} onKeyDown={(e) => {
    if (e.key === 'Escape' && !running) { if (page === 'main') onClose(); else go('main'); }
  }} onFocus={(event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement) || !target.matches('input[type="text"], input:not([type]), textarea, select')) return;
    window.setTimeout(() => {
      if (document.activeElement === target && document.documentElement.classList.contains('aura-keyboard')) {
        target.scrollIntoView({ block: 'center', behavior: reduceMotion ? 'instant' : 'smooth' });
      }
    }, 280);
  }} initial={reduceMotion ? { opacity: 0 } : { x: '100%' }} animate={{ opacity: 1, x: 0 }}
    transition={reduceMotion ? { duration: 0.15 } : { type: 'spring', stiffness: 380, damping: 38 }}
    className="fixed inset-0 z-40 flex flex-col bg-canvas text-fg/90"
    style={{ paddingTop: 'var(--safe-top)', paddingBottom: 'var(--aura-bottom)' }}>
    <header className="mx-auto flex min-h-14 w-full max-w-xl items-center justify-between px-4">
      {page === 'main' ? <div className="w-11" /> :
        <button type="button" className="aura-icon" data-aura-settings-back aria-label="返回设置" disabled={running} onClick={() => go('main')}><ArrowLeft size={21} /></button>}
      <h1 className="text-title">{titles[page]}</h1>
      <button type="button" className="aura-icon" aria-label="关闭设置" disabled={running} onClick={onClose}><X size={22} /></button>
    </header>
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4">
      <div className="mx-auto max-w-[530px] space-y-7 pb-8 pt-3">
        {page === 'main' && <>
          <button type="button" className="aura-group aura-row gap-3 active:bg-fg/[.05]"
            onClick={() => { setNameDraft(settings.userName); go('profile'); }}>
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-s3 text-subhead font-semibold text-fg/80">
              {Array.from(settings.userName)[0] || <UserRound size={19} />}
            </span>
            <span className="min-w-0 flex-1 break-words text-headline">{settings.userName || '添加名字'}</span>
            <ChevronRight size={16} className="shrink-0 text-fg/40" />
          </button>
          <Section title="AURA">
            <SettingRow label="形象" onClick={() => onEditRole('avatar')} />
            <SettingRow label="性格" onClick={() => onEditRole('persona')} />
            <SettingRow label="声音" value="中文女声" onClick={() => go('voice')} />
          </Section>
          <Section title="记忆">
            <ToggleRow label="长期记忆" checked={settings.autoMemoryEnabled} onChange={(autoMemoryEnabled) => onUpdate({ autoMemoryEnabled })} />
            <SettingRow label="管理记忆" value={count} onClick={onOpenMemory} />
            <ToggleRow label="知道时间" checked={settings.timeAwareEnabled} onChange={(timeAwareEnabled) => onUpdate({ timeAwareEnabled })} />
          </Section>
          <Section title="连接">
            <SettingRow label="邮箱与技能" value={email ? '已连接邮箱' : undefined} onClick={onOpenSkills} />
            <SettingRow label="日程与闹钟" value={settings.enableCalendarTools ? "已开启" : "已关闭"} onClick={() => go("calendar")} />
            <ToggleRow label="联网搜索" checked={settings.enableWebTools} onChange={(enableWebTools) => onUpdate({ enableWebTools })} />
          </Section>
          <Section title="模型">
            <SettingRow label="对话模型" value={providers.find((p) => p.id === settings.activeProviderId)?.name === '主力接口' ? undefined : providers.find((p) => p.id === settings.activeProviderId)?.name}
              onClick={() => onOpenModel(false)} />
            <SettingRow label="接口管理" value={providers.filter((p) => p.baseUrl).length + ' 个'} onClick={() => onOpenModel(true)} />
          </Section>
          <Section title="通用">
            <Segmented label="外观" value={settings.theme} options={[['system', '自动'], ['light', '浅色'], ['dark', '深色']]}
              onChange={(theme) => onUpdate({ theme })} />
            <Segmented label="字号" value={settings.fontSize} options={[['sm', '小'], ['md', '标准'], ['lg', '大']]}
              onChange={(fontSize) => onUpdate({ fontSize })} />
            <SettingRow label="图片画质" value={settings.imageQuality === 'high' ? '高清' : '标准'} onClick={() => go('image')} />
            <ToggleRow label="触感反馈" checked={settings.hapticsEnabled} onChange={(hapticsEnabled) => onUpdate({ hapticsEnabled })} />
            <ToggleRow label="减弱动效" checked={settings.reduceMotion} onChange={(reduceMotion) => onUpdate({ reduceMotion })} />
          </Section>
          <Section title="数据">
            <SettingRow label="备份与恢复" onClick={() => go('data')} />
          </Section>
          <div className="aura-group"><SettingRow label="清空对话" danger onClick={() => go('clear')} /></div>
          <details className="group">
            <summary className="aura-row cursor-pointer list-none text-subhead text-fg/60">高级
              <ChevronDown size={16} className="group-open:rotate-180" />
            </summary>
            <div className="aura-group divide-y divide-line/[0.06]">
              <ToggleRow label="省流模式" checked={settings.autoCompressEnabled} onChange={(autoCompressEnabled) => onUpdate({ autoCompressEnabled })} />
              <SettingRow label="整理用模型" value={providers.find((p) => p.id === settings.backgroundProviderId)?.name || '跟随对话'} onClick={() => go('organize')} />
              <SettingRow label="每日整理上限" value={settings.maxDailyBgCalls} onClick={() => go('calls')} />
              <SettingRow label="每日用量上限" value={settings.maxDailyBgTokens / 10_000 + ' 万'} onClick={() => go('budget')} />
            </div>
          </details>
        </>}
        {page === 'profile' && <form className="space-y-4" onSubmit={(event) => {
          event.preventDefault();
          onUpdate({ userName: normalizeUserName(nameDraft) });
          go('main');
        }}>
          <Section title="称呼">
            <label className="aura-row">
              <input type="text" aria-label="你的名字" placeholder="输入你的名字" autoComplete="nickname" maxLength={48}
                className="w-full bg-transparent text-body" value={nameDraft} onChange={(event) => setNameDraft(event.target.value)} />
            </label>
          </Section>
          <button className="aura-primary w-full" type="submit">保存</button>
        </form>}
        {page === 'voice' && <Section title="中文语音">
          {(settings.voice.ttsMode === 'cloud' || settings.voice.ttsProviderId) &&
            <Segmented label="声音来源" value={settings.voice.ttsMode === 'cloud' ? 'cloud' : 'offline'}
              options={[['offline', '本机'], ['cloud', '云端']]}
              onChange={(ttsMode) => onUpdate({ voice: { ...settings.voice, ttsMode } })} />}
          <ToggleRow label="语音后朗读" checked={settings.voice.autoSpeakOnVoiceInput}
            onChange={(autoSpeakOnVoiceInput) => onUpdate({ voice: { ...settings.voice, autoSpeakOnVoiceInput } })} />
          <SettingRow label={pack.status === 'ready' ? '移除语音包' : pack.status === 'failed' ? '重试下载' : '下载语音包'}
            value={pack.status === 'ready' ? '已就绪' : pack.status === 'downloading' ? Math.round(pack.progress * 100) + '%' : '约 54 MB'}
            onClick={() => {
              if (pack.status === 'downloading') return;
              if (pack.status === 'ready') {
                if (window.confirm('移除后将使用手机的中文声音。')) void safe(() => auraBridge.removeVoicePack());
              } else {
                setStatus('');
                setPack((current) => ({ ...current, status: 'downloading' }));
                void auraBridge.downloadVoicePack().catch((e: Error) => setStatus(e.message)).finally(() => {
                  void auraBridge.voicePackStatus().then(setPack).catch(() => {});
                });
              }
            }} />
          <SettingRow label={previewing ? '停止试听' : '试听'} value={pack.status === 'ready' ? '中文女声' : '手机声音'} onClick={() => {
            const previous = previewId.current;
            if (previous) {
              previewId.current = '';
              setPreviewing(false);
              void auraBridge.stopSpeaking(previous).catch(() => {});
              return;
            }
            const id = previewName + '-' + Date.now();
            previewId.current = id;
            setPreviewing(true);
            setStatus('');
            void auraBridge.speakText({ text: '你好，我是 Aura。今天想聊些什么？', mode: 'offline', requestId: id }).then((result) => {
              if (result.ok || previewId.current !== id) return;
              previewId.current = '';
              setPreviewing(false);
            }).catch((error: Error) => {
              if (previewId.current !== id) return;
              previewId.current = '';
              setPreviewing(false);
              setStatus(error.message);
            });
          }} />
        </Section>}
        {page === 'calendar' && <>
          <Section title="系统服务">
            <ToggleRow label="日程与闹钟" checked={settings.enableCalendarTools}
              onChange={(enableCalendarTools) => onUpdate({ enableCalendarTools })} />
          </Section>
          <Section title="权限状态">
            {([
              ['calendar', '日历读写'], ['microphone', '麦克风'], ['notifications', '通知'], ['clock', '精确闹钟']
            ] as const).map(([id, label]) => <SettingRow key={id} label={label}
              value={permissions ? accessLabel[permissions[id]] : '在手机上查看'}
              disabled={running || permissions?.[id] === 'unavailable'} onClick={() => askAccess(id)} />)}
            <SettingRow label="文件读写" value="按所选文件授权" onClick={onPickFile} />
          </Section>
        </>}
        {page === 'image' && <Section title="发送画质"><Segmented label="图片画质" value={settings.imageQuality || 'standard'}
          options={[['standard', '标准'], ['high', '高清']]} onChange={(imageQuality) => onUpdate({ imageQuality })} /></Section>}
        {page === 'organize' && <Section title="整理用模型">
          <label className="aura-row">接口
            <select className="aura-field max-w-[65%] bg-s3" value={settings.backgroundProviderId}
              onChange={(e) => onUpdate({ backgroundProviderId: e.target.value, backgroundModelId: '' })}>
              <option value="">跟随对话</option>
              {providers.filter((p) => p.baseUrl).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <label className="aura-row">模型<input className="aura-field max-w-[65%] bg-s3" key={settings.backgroundProviderId} defaultValue={settings.backgroundModelId}
            placeholder="跟随接口" onBlur={(e) => onUpdate({ backgroundModelId: e.target.value.trim() })} /></label>
        </Section>}
        {(page === 'calls' || page === 'budget') && <Section title={titles[page]}>
          <div className="aura-row"><span>{page === 'calls' ? settings.maxDailyBgCalls : settings.maxDailyBgTokens / 10_000 + ' 万'}</span>
            <div className="flex gap-2">{[-1, 1].map((dir) => <button type="button" key={dir} aria-label={dir < 0 ? '减少' : '增加'}
              className="aura-icon bg-s3 text-headline" onClick={() => page === 'calls'
                ? onUpdate({ maxDailyBgCalls: Math.min(100, Math.max(1, settings.maxDailyBgCalls + dir)) })
                : onUpdate({ maxDailyBgTokens: Math.min(500_000, Math.max(5_000, settings.maxDailyBgTokens + dir * 5_000)) })}>{dir < 0 ? '−' : '+'}</button>)}</div>
          </div>
          <div className="aura-row text-fg/60">{page === 'calls' ? '今日已整理 ' + budget.usedCalls + ' 次' : '今日已用 ' + budget.usedTokens.toLocaleString('zh-CN')}</div>
        </Section>}
        {page === 'data' && <Section title="本机数据">
          <SettingRow label="导出备份" onClick={() => { if (!running) void safe(async () => {
            const result = await auraBridge.exportBackupZip();
            if (result.ok) setStatus('备份已保存');
          }); }} />
          <SettingRow label="选择备份" onClick={() => { if (!running) void safe(async () => {
            const result = await auraBridge.pickAndInspectBackupZip();
            if (result.ok) setPicked(true);
          }); }} />
          {picked && <div className="space-y-2 p-4"><p className="text-callout">恢复会以备份中的内容替换本机对话、头像和记忆。</p>
            <button type="button" className="aura-primary w-full" disabled={running || busyWithChat}
              onClick={() => void safe(async () => { await auraBridge.confirmRestoreBackupZip(); await onRestored(); setPicked(false); setStatus('已恢复备份'); })}>恢复备份</button>
          </div>}
        </Section>}
        {page === 'clear' && <Section title="当前角色">
          <div className="p-4 text-callout">清空后无法恢复。相关的自动记忆会停用。</div>
          <button type="button" className="aura-row text-danger" disabled={running || busyWithChat} onClick={() => void safe(async () => {
            await onDeleteChats(); go('main');
          })}>清空当前角色的对话</button>
        </Section>}
        {(status || running) && <p role="status" className="px-4 text-callout text-fg/65">{running ? '处理中' : status}</p>}
      </div>
    </div>
  </motion.div>;
}
