import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Browser } from '@capacitor/browser';
import { motion } from 'framer-motion';
import {
  AlarmClock,
  Brain,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  FileText,
  Globe,
  Info,
  Loader2,
  Mail,
  MapPin,
  Pencil,
  Quote,
  RotateCcw,
  Sparkles,
  Volume2,
  VolumeX
} from 'lucide-react';
import type { AgentFile, ChatAttachment, ChatMessage, ToolExecutionStep, WebSource } from '../types';
import { auraBridge } from '../bridge/auraNative';
import { renderRichMarkdown, renderStreamingMarkdown } from '../utils/markdown';
import { resolveRenderableMediaUrl } from '../utils/fileParser';
import { scanToolText } from '../utils/toolProtocol';
import { SpringModalSheet } from './SpringModalSheet';
import { AuraDateTimePicker } from './AuraControls';

type Pending = NonNullable<ToolExecutionStep['pendingAction']>;
type Props = {
  message: ChatMessage;
  filesDirPath: string;
  isGeneratingAny: boolean;
  speakingMsgId: string | null;
  last: boolean;
  reduceMotion: boolean;
  statusHint: string;
  avatar: React.ReactNode;
  onRegenerate: (msg: ChatMessage) => void;
  onSwitchVariant: (msg: ChatMessage, index: number) => void;
  onToggleSpeak: (msg: ChatMessage) => void;
  onApproveAction: (msg: ChatMessage, step: ToolExecutionStep, pending: Pending, showClock?: boolean) => Promise<void>;
  onOpenMemoryItem: (memoryId: string) => void;
  onRevokeMemoryBadge: (msg: ChatMessage, memoryId: string) => void;
  onEditUserMessage?: (msg: ChatMessage, nextText: string) => Promise<void>;
  onQuoteMessage?: (msg: ChatMessage) => void;
};

function publicUrl(raw: string): URL | undefined {
  try {
    const url = new URL(raw);
    if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) return url;
  } catch { /* Ignore invalid links. */ }
  return undefined;
}

async function openSource(url: string) {
  const href = publicUrl(url)?.href;
  if (!href) return;
  if (auraBridge.isNative) await Browser.open({ url: href });
  else window.open(href, '_blank', 'noopener,noreferrer');
}

function time(ms?: number) {
  return ms ? new Date(ms).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : '';
}

function toolDisplayLabel(step: ToolExecutionStep): string {
  if (step.toolName.includes('gmail_fetch')) return step.status === 'running' ? '正在查收件箱' : '已查阅邮件';
  if (step.toolName.includes('gmail_prepare')) return step.status === 'running' ? '正在起草邮件' : '已拟好邮件草稿';
  if (step.toolName.includes('web_search')) return step.status === 'running' ? '正在联网搜索' : '已完成联网搜索';
  if (step.toolName.includes('web_read')) return step.status === 'running' ? '正在深读网页' : '已读取网页正文';
  if (step.toolName.includes('calendar')) return step.status === 'running' ? '正在查看日程' : '已核对系统日程';
  if (step.toolName.includes('alarm')) return step.status === 'running' ? '正在准备闹钟' : '已准备闹钟';
  if (step.toolName.includes('file')) return step.status === 'running' ? '正在生成文件' : '已生成文件';
  return step.displayTitle || (step.status === 'running' ? '正在调用工具' : '已完成工具调用');
}

function FileCard({ name, size, note, onClick, onDownload }: {
  name: string; size: number; note?: string; onClick: () => void; onDownload?: () => void;
}) {
  const ext = name.split('.').pop()?.toUpperCase().slice(0, 5) || '文件';
  const sizeLabel = size >= 1024 * 1024 ? (size / (1024 * 1024)).toFixed(1) + ' MB' : Math.max(1, Math.round(size / 1024)) + ' KB';
  const color = ext === 'PDF' ? 'bg-danger/15 text-danger'
    : /^DOC/.test(ext) ? 'bg-accent/15 text-accent'
    : /^XLS|CSV$/.test(ext) ? 'bg-success/15 text-success' : 'bg-s2 text-fg/70';
  return <div className="aura-card flex w-full items-center gap-1 p-2.5">
    <button type="button" onClick={onClick} aria-label={'预览 ' + name} className="flex min-w-0 flex-1 items-center gap-3 text-left">
      <span className={'grid h-12 w-10 shrink-0 place-items-center rounded-sm text-caption font-bold ' + color}>{ext}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-callout font-medium">{name}</span>
        <span className="mt-0.5 block text-caption text-fg/55">{[note, sizeLabel].filter(Boolean).join(' · ')}</span>
      </span>
      {!onDownload && <ChevronRight size={17} className="shrink-0 text-fg/45" />}
    </button>
    {onDownload && <button type="button" className="aura-icon" aria-label="保存文件" onClick={onDownload}><Download size={19} /></button>}
  </div>;
}

function ActionCard({ step, locked, reduceMotion, onApprove }: {
  step: ToolExecutionStep; locked: boolean; reduceMotion: boolean;
  onApprove: (value: Pending, showClock?: boolean) => Promise<void>;
}) {
  const [draft, setDraft] = useState(step.pendingAction!);
  const [editing, setEditing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const claimed = useRef(false);
  const isMail = draft.type === 'send_email';
  const isAlarm = draft.type === 'set_alarm';
  const Icon = isMail ? Mail : isAlarm ? AlarmClock : CalendarDays;
  const done = step.status === 'approved';
  const title = isMail ? '发送邮件' : draft.title || (isAlarm ? '闹钟' : '日程');
  const alarm = String(draft.hour ?? 0).padStart(2, '0') + ':' + String(draft.minute ?? 0).padStart(2, '0');
  const when = isAlarm ? alarm : [time(draft.startMs), time(draft.endMs)].filter(Boolean).join(' – ');
  const shownDate = draft.startMs ? new Date(draft.startMs) : null;
  const receipt = step.actionReceipt;
  const canCheckClock = isAlarm && (receipt === 'alarm_requested' || receipt === 'alarm_opened');
  const canSubmitLegacy = done && !isMail && !receipt;
  let doneText = isMail ? '已发给 ' + draft.to : isAlarm ? '曾打开时钟' : '曾打开日历';
  if (receipt === 'calendar_written') doneText = '已写入系统日历';
  if (receipt === 'alarm_confirmed') doneText = '已设闹钟 · ' + alarm;
  if (receipt === 'alarm_requested') doneText = '已交给系统时钟 · ' + alarm;
  if (receipt === 'alarm_opened') doneText = '请在系统时钟核对 · ' + alarm;
  const patch = (fields: Partial<Pending>) => setDraft((d) => ({ ...d, ...fields }));

  const submit = async (showClock = false) => {
    if (claimed.current || locked || (done && !canSubmitLegacy && !canCheckClock)) return;
    setError('');
    if (isMail && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(draft.to || '') || !draft.body?.trim())) {
      setError('请填写收件人和正文');
      return;
    }
    if (!isMail && !isAlarm && (!draft.startMs || !draft.endMs || draft.endMs <= draft.startMs)) {
      setError('请检查起止时间');
      return;
    }
    claimed.current = true;
    setSending(true);
    try { await onApprove(draft, showClock); setEditing(false); setExpanded(false); }
    catch (e) { setError((e as Error).message); }
    finally { claimed.current = false; setSending(false); }
  };

  return <motion.div layout className="aura-card">
    {done && !expanded ? <button type="button" className="flex w-full min-w-0 items-center gap-2 text-left text-callout text-fg/75"
      onClick={() => setExpanded(true)}>
      {canCheckClock ? <AlarmClock size={16} className="shrink-0" /> : <Check size={16} className="shrink-0 text-success" />}
      <span className="break-words">{doneText}{isMail && step.completedAt ? ' · ' + time(step.completedAt) : ''}</span>
      {canCheckClock && <ChevronRight size={16} className="ml-auto shrink-0" />}
    </button> : <>
      <div className="mb-2.5 flex items-center justify-between text-caption text-faint">
        <span>{isMail ? '邮件草稿' : isAlarm ? '闹钟提醒' : '日程确认'}</span>
        {!done && !editing && <span>待你确认</span>}
      </div>
      <div className="flex items-start gap-3">
        {shownDate && !isMail && !isAlarm ?
          <span className="grid w-14 shrink-0 justify-items-center rounded-[12px] bg-s2 px-1.5 py-2 text-fg">
            <span className="text-caption text-muted">{shownDate.getMonth() + 1} 月</span>
            <span className="aura-serif text-[22px] leading-tight font-bold tabular-nums">{shownDate.getDate()}</span>
          </span> : <span className="grid h-10 w-10 shrink-0 place-items-center rounded-[10px] bg-s2 text-muted"><Icon size={18} /></span>}
        <div className="min-w-0 flex-1">
          <p className="aura-serif break-words text-[19px] font-bold leading-snug text-fg">{title}</p>
          {!isMail && <p className="mt-0.5 text-subhead text-muted tabular-nums">
            {!isAlarm && shownDate && shownDate.toLocaleDateString('zh-CN', { weekday: 'short' })} {when}
          </p>}
          {!isMail && draft.location && <p className="mt-1 flex items-center gap-1 text-caption text-faint"><MapPin size={13} />{draft.location}</p>}
        </div>
      </div>
      {step.conflict && !isMail && !isAlarm && !done && draft.startMs === step.pendingAction?.startMs && draft.endMs === step.pendingAction?.endMs &&
        <p className="mt-2.5 rounded-[10px] bg-danger/10 px-3 py-1.5 text-caption text-danger">与「{step.conflict}」时间重叠</p>}
      {isMail && (editing ? <div className="mt-3 space-y-2">
        <input className="aura-field" type="email" aria-label="收件人" placeholder="收件人邮箱" value={draft.to || ''} onChange={(e) => patch({ to: e.target.value })} />
        <input className="aura-field" aria-label="主题" placeholder="邮件主题" value={draft.subject || ''} onChange={(e) => patch({ subject: e.target.value })} />
        <textarea className="aura-field" rows={4} aria-label="邮件正文" placeholder="正文内容" value={draft.body || ''} onChange={(e) => patch({ body: e.target.value })} />
      </div> : <div className="mt-3 border-t border-hairline pt-3 text-callout">
        <dl className="grid grid-cols-[2.8rem_1fr] gap-y-1">
          <dt className="text-faint">给</dt><dd className="break-all">{draft.to}</dd>
          <dt className="text-faint">主题</dt><dd className="break-words">{draft.subject || '无主题'}</dd>
        </dl>
        <div className="mt-2 rounded-[12px] bg-s2/75 p-3">
          <p className={'whitespace-pre-wrap break-words text-fg/85 ' + (!expanded ? 'line-clamp-4' : '')}>{draft.body}</p>
          {(draft.body || '').length > 140 && <button type="button" className="mt-1 min-h-8 w-full text-right text-caption text-muted"
            onClick={() => setExpanded(!expanded)}>{expanded ? '收起' : '展开全文'}</button>}
        </div>
      </div>)}
      {receipt === 'calendar_written' && <p className="mt-3 text-caption text-muted">已设置提前 10 分钟提醒</p>}
      {!isMail && editing && <div className="mt-3 space-y-2.5">
        <input className="aura-field" aria-label="名称" placeholder="日程或闹钟名称" value={draft.title || ''} onChange={(e) => patch({ title: e.target.value })} />
        {isAlarm ? (
          <AuraDateTimePicker
            mode="time"
            label="闹钟时间"
            hour={draft.hour ?? 8}
            minute={draft.minute ?? 0}
            reduceMotion={reduceMotion}
            onChangeTime={(hour, minute) => patch({ hour, minute })}
          />
        ) : (
          <>
            <AuraDateTimePicker
              mode="datetime"
              label="开始时间"
              timestampMs={draft.startMs}
              reduceMotion={reduceMotion}
              onChangeTimestamp={(startMs) => {
                const dur = draft.startMs && draft.endMs && draft.endMs > draft.startMs ? draft.endMs - draft.startMs : 60 * 60_000;
                patch({ startMs, endMs: draft.endMs && draft.endMs > startMs ? draft.endMs : startMs + dur });
              }}
            />
            <AuraDateTimePicker
              mode="datetime"
              label="结束时间"
              timestampMs={draft.endMs}
              reduceMotion={reduceMotion}
              onChangeTimestamp={(endMs) => patch({ endMs })}
            />
            <input className="aura-field" aria-label="地点" placeholder="地点（可选）" value={draft.location || ''} onChange={(e) => patch({ location: e.target.value })} />
          </>
        )}
      </div>}
      {error && <p role="alert" className="mt-2 text-caption text-danger">{error}</p>}
      {done ? <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className="aura-secondary" onClick={() => setExpanded(false)}>收起</button>
        {(canCheckClock || canSubmitLegacy) && <button type="button" className="aura-primary" disabled={sending || locked}
          onClick={() => void submit(canCheckClock)}>{sending ? '处理中' : canCheckClock ? '在时钟核对' : isAlarm ? '设闹钟' : '加到日程'}</button>}
      </div> :
        <div className="mt-3.5 grid grid-cols-2 gap-2.5">
          <button type="button" className="aura-secondary" disabled={sending || locked} onClick={() => setEditing(!editing)}>
            {editing ? '完成编辑' : isMail ? '改一下' : '改时间'}
          </button>
          <button type="button" className="aura-primary" disabled={sending || locked} onClick={() => void submit()}>
            {sending ? '处理中' : isMail ? '确认发送' : isAlarm ? '设闹钟' : '加到日程'}
          </button>
        </div>}
    </>}
  </motion.div>;
}

function ReasoningCapsule({ reasoning, streaming, hasBody }: { reasoning: string; streaming: boolean; hasBody: boolean }) {
  const [userToggled, setUserToggled] = useState<boolean | null>(null);
  const thinkingNow = streaming && !hasBody;
  const open = userToggled !== null ? userToggled : thinkingNow;

  if (!reasoning.trim()) return null;

  return (
    <div className="w-full">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setUserToggled(!open)}
        className="inline-flex min-h-8 items-center gap-1.5 rounded-full bg-s2 px-3 text-caption text-muted transition-colors hover:bg-s3"
      >
        {thinkingNow ? (
          <Loader2 size={13} className="shrink-0 animate-spin text-accent" />
        ) : (
          <Brain size={13} className="shrink-0 text-faint" />
        )}
        <span className={thinkingNow ? 'aura-shimmer font-medium' : 'font-medium'}>
          {thinkingNow ? '正在思考…' : '思考过程'}
        </span>
        <ChevronDown size={13} className={'shrink-0 text-faint transition-transform duration-150 ' + (open ? 'rotate-180' : '')} />
      </button>

      {open && (
        <div className="mt-2 rounded-[14px] border border-hairline bg-s1 px-3.5 py-2.5 text-subhead leading-relaxed text-muted">
          <p className="whitespace-pre-wrap break-words">{reasoning}</p>
        </div>
      )}
    </div>
  );
}

function ToolStepsPill({ steps }: { steps: ToolExecutionStep[] }) {
  const [open, setOpen] = useState(false);
  if (!steps.length) return null;
  const running = steps.find((s) => s.status === 'running');
  const label = running
    ? toolDisplayLabel(running) + '…'
    : steps.length === 1
    ? toolDisplayLabel(steps[0])
    : `已完成 ${steps.length} 项工具步骤`;

  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex min-h-8 items-center gap-1.5 rounded-full bg-s2 px-3 text-caption text-muted transition-colors hover:bg-s3"
      >
        {running ? (
          <Loader2 size={13} className="shrink-0 animate-spin text-accent" />
        ) : (
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
        )}
        <span className={running ? 'aura-shimmer font-medium' : 'font-medium'}>{label}</span>
        <ChevronDown size={13} className={'shrink-0 text-faint transition-transform duration-150 ' + (open ? 'rotate-180' : '')} />
      </button>

      {open && (
        <ul className="mt-2 space-y-1.5 rounded-[14px] border border-hairline bg-s1 px-3.5 py-2.5 text-caption text-muted">
          {steps.map((s) => (
            <li key={s.id} className="flex items-start gap-2">
              <span className="mt-1 shrink-0">
                {s.status === 'running' ? <Loader2 size={12} className="animate-spin text-accent" /> : <Check size={12} className="text-muted" />}
              </span>
              <span className="min-w-0 flex-1 break-words">
                <span className="font-medium text-fg">{toolDisplayLabel(s)}</span>
                {s.argsSummary && <span className="ml-1.5 text-faint">{s.argsSummary}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function MemoryPills({ badges, onEdit, onForget }: {
  badges: NonNullable<ChatMessage['memoryBadges']>;
  onEdit: (id: string) => void;
  onForget: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const visible = badges.filter((badge) => !badge.revoked);
  const first = visible[0];
  const label = visible.length > 1
    ? (visible.some((badge) => badge.isPendingSuggestion || badge.updated) ? '记忆 · ' : '记住了 ') + visible.length + ' 条'
    : first?.isPendingSuggestion ? '建议更新' : first?.updated ? '更新了记忆' : '记住了';
  return <motion.div initial={{ opacity: 0, scale: .97 }} animate={{ opacity: 1, scale: 1 }}
    className="w-fit max-w-full rounded-[14px] bg-s2 text-caption text-muted">
    <button type="button" className="flex min-h-8 max-w-full items-center gap-1.5 px-3" onClick={() => setOpen(!open)}
      aria-expanded={open && Boolean(first)} disabled={!first}>
      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
      {first ? <>
        <span className="shrink-0 font-medium text-fg">{label}</span>
        {visible.length === 1 && <span className="min-w-0 max-w-[16em] truncate text-muted">· {first.summary}</span>}
        <ChevronDown size={13} className={'shrink-0 text-faint transition-transform ' + (open ? 'rotate-180' : '')} />
      </> : '已忘掉'}
    </button>
    {open && visible.length > 0 && <ul className="divide-y divide-hairline px-3 pb-2">
      {visible.map((badge) => <li key={badge.memoryId} className="border-t border-hairline py-2">
        <p className="break-words text-callout text-fg">{badge.summary}</p>
        <div className="mt-1 flex gap-2">
          <button type="button" className="min-h-8 rounded-full px-2.5 text-caption text-fg active:bg-s3" onClick={() => onEdit(badge.memoryId)}>改一下</button>
          <button type="button" className="min-h-8 rounded-full px-2.5 text-caption text-muted active:bg-s3" onClick={() => onForget(badge.memoryId)}>忘掉</button>
        </div>
      </li>)}
    </ul>}
  </motion.div>;
}

export function MessageItem(props: Props) {
  const { message, filesDirPath, reduceMotion } = props;
  const [details, setDetails] = useState(false);
  const [menu, setMenu] = useState(false);
  const [userActionsOpen, setUserActionsOpen] = useState(false);
  const [editingUser, setEditingUser] = useState(false);
  const [editDraft, setEditDraft] = useState(message.content);
  const [copied, setCopied] = useState(false);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [highlight, setHighlight] = useState<number>();
  const [preview, setPreview] = useState<ChatAttachment | AgentFile>();
  const [imagePreview, setImagePreview] = useState<string[]>([]);
  const [imageIndex, setImageIndex] = useState(0);
  const [zoom, setZoom] = useState(1);
  const points = useRef(new Map<number, { x: number; y: number }>());
  const [notice, setNotice] = useState('');
  const hold = useRef<number>();
  const timer = useRef<number>();
  const sourceId = useId();
  const origin = useRef<{ x: number; y: number }>();

  const streaming = message.status === 'streaming';
  const isUser = message.role === 'user';
  const audioActive = props.speakingMsgId === message.id;

  const body = useMemo(() => isUser ? message.content : scanToolText(message.content, !streaming).content,
    [isUser, message.content, streaming]);
  const cleanReasoning = useMemo(() => isUser ? '' : scanToolText(message.reasoning || '', !streaming).content,
    [isUser, message.reasoning, streaming]);

  // 流式期间平稳实时渲染 Markdown，完成后切换为全量 KaTeX + 高亮渲染
  const html = useMemo(() => {
    if (isUser || !body) return '';
    return streaming ? renderStreamingMarkdown(body) : renderRichMarkdown(body);
  }, [isUser, streaming, body]);

  const steps = message.toolSteps || [];
  const sources = steps.flatMap((s) => s.sources || []).filter((s, index, all) => publicUrl(s.url) &&
    all.findIndex((candidate) => candidate.url === s.url) === index);
  const stepRunning = steps.find((s) => s.status === 'running');
  const status = stepRunning ? toolDisplayLabel(stepRunning) + '…' : props.statusHint;

  useEffect(() => () => { window.clearTimeout(hold.current); window.clearTimeout(timer.current); }, []);

  const copy = async (value: string, buttonEl?: HTMLElement | null) => {
    try {
      if (navigator.clipboard) await navigator.clipboard.writeText(value);
      else {
        const el = document.createElement('textarea');
        el.value = value;
        document.body.append(el);
        el.select();
        document.execCommand('copy');
        el.remove();
      }
      if (buttonEl) {
        const prev = buttonEl.textContent;
        buttonEl.textContent = '已复制';
        window.setTimeout(() => { if (buttonEl.isConnected) buttonEl.textContent = prev; }, 1400);
      } else {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1300);
      }
    } catch { setNotice('复制失败'); }
  };

  const fileDownload = (file: AgentFile) => void auraBridge.exportAgentFile(file).then((r) => {
    if (r.ok) setNotice('文件已保存');
  }).catch((e: Error) => setNotice(e.message));
  const tryOpen = (url: string) => void openSource(url).catch(() => setNotice('无法打开来源'));
  const seenFiles = isUser ? [] : steps.flatMap((s) => s.file ? [s.file] : []);
  const imageUrls = (message.attachments || []).filter((a) => a.kind === 'image')
    .map((a) => resolveRenderableMediaUrl(a.mediaRelPath, filesDirPath) || a.previewUrl || '').filter(Boolean);
  const docs = (message.attachments || []).filter((a) => a.kind === 'document');
  const begin = { opacity: 0, y: 10 };

  const operations = <div className="-ml-1.5 flex items-center gap-2 text-faint">
    {body && <>
      <button type="button" className="aura-icon h-9 w-9 text-faint hover:text-fg" onClick={() => void copy(body)} aria-label="复制回复">
        {copied ? <Check size={15} className="text-fg" /> : <Copy size={15} />}
      </button>
      <button type="button" className="aura-icon h-9 w-9 text-faint hover:text-fg" onClick={() => props.onToggleSpeak(message)} aria-label={audioActive ? '停止朗读' : '朗读回复'}>
        {audioActive ? <VolumeX size={16} className="text-accent" /> : <Volume2 size={16} />}
      </button>
      {props.onQuoteMessage && (
        <button type="button" className="aura-icon h-9 w-9 text-faint hover:text-fg" onClick={() => props.onQuoteMessage?.(message)} aria-label="引用回复">
          <Quote size={15} />
        </button>
      )}
    </>}
    <button type="button" className="aura-icon h-9 w-9 text-faint hover:text-fg" onClick={() => props.onRegenerate(message)} disabled={props.isGeneratingAny} aria-label="重新生成">
      <RotateCcw size={15} />
    </button>
    {(message.variants?.length || 0) > 1 && <div className="ml-0.5 inline-flex items-center gap-0.5 text-caption tabular-nums text-faint">
      <button type="button" className="aura-icon h-8 w-8" aria-label="上一版" disabled={props.isGeneratingAny || message.activeVariantIndex <= 0}
        onClick={() => props.onSwitchVariant(message, message.activeVariantIndex - 1)}><ChevronLeft size={15} /></button>
      <span>{message.activeVariantIndex + 1}/{message.variants.length}</span>
      <button type="button" className="aura-icon h-8 w-8" aria-label="下一版" disabled={props.isGeneratingAny || message.activeVariantIndex >= message.variants.length - 1}
        onClick={() => props.onSwitchVariant(message, message.activeVariantIndex + 1)}><ChevronRight size={15} /></button>
    </div>}
    {menu && <button type="button" className="aura-icon h-9 w-9 text-faint hover:text-fg" aria-label="回复详情" onClick={() => setDetails(true)}><Info size={15} /></button>}
  </div>;

  return <motion.article initial={reduceMotion ? false : begin} animate={{ opacity: 1, y: 0 }}
    transition={reduceMotion ? { duration: 0.15 } : { type: 'spring', stiffness: 480, damping: 38, mass: 0.6 }}
    className={'group min-w-0 ' + (isUser ? 'flex flex-col items-end gap-1.5' : 'space-y-3')}
    onContextMenu={(e) => {
      if (!isUser) {
        if (!(e.target as HTMLElement).closest('.aura-selectable')) e.preventDefault();
        setMenu(true);
      } else {
        setUserActionsOpen(true);
      }
    }}
    onPointerDown={(e) => {
      if (streaming || (e.target as HTMLElement).closest('button, a, input, textarea, details')) return;
      origin.current = { x: e.clientX, y: e.clientY };
      window.clearTimeout(hold.current);
      hold.current = window.setTimeout(() => {
        if (isUser) setUserActionsOpen(true);
        else setMenu(true);
      }, 480);
    }}
    onPointerMove={(e) => {
      if (origin.current && Math.hypot(origin.current.x - e.clientX, origin.current.y - e.clientY) > 12) window.clearTimeout(hold.current);
    }}
    onPointerCancel={() => window.clearTimeout(hold.current)}
    onPointerUp={() => window.clearTimeout(hold.current)}>
    {isUser ? <>
      {imageUrls.length > 0 && <div className={'grid gap-2 ' + (imageUrls.length > 1 ? 'w-[78%] max-w-[320px] grid-cols-2' : 'max-w-[220px]')}>
        {imageUrls.slice(0, 4).map((src, index) => <button type="button" key={index} aria-label={'查看图片 ' + (index + 1)}
          className="relative overflow-hidden rounded-lg border border-hairline bg-s2" onClick={() => { setZoom(1); setImageIndex(index); setImagePreview(imageUrls); }}>
          <img src={src} alt="" className="aspect-square w-full object-cover" />
          {index === 3 && imageUrls.length > 4 && <span className="absolute inset-0 grid place-items-center bg-black/45 text-title text-white">+{imageUrls.length - 4}</span>}
        </button>)}
      </div>}
      {docs.map((doc) => <div key={doc.id} className="w-[78%] max-w-[330px]"><FileCard name={doc.name} size={doc.sizeBytes}
        note={doc.metaLabel} onClick={() => setPreview(doc)} /></div>)}
      {editingUser ? (
        <div className="aura-card w-full max-w-[92%] space-y-2.5 sm:max-w-[82%]">
          <textarea
            rows={3}
            className="aura-field bg-s2/60"
            value={editDraft}
            onChange={(e) => setEditDraft(e.target.value)}
            aria-label="编辑消息"
          />
          <div className="flex justify-end gap-2">
            <button type="button" className="aura-secondary min-h-9 px-3.5 text-subhead" onClick={() => setEditingUser(false)}>
              取消
            </button>
            <button
              type="button"
              className="aura-primary min-h-9 px-4 text-subhead"
              disabled={!editDraft.trim() || props.isGeneratingAny}
              onClick={() => {
                const next = editDraft.trim();
                setEditingUser(false);
                setUserActionsOpen(false);
                void props.onEditUserMessage?.(message, next);
              }}
            >
              保存并重发
            </button>
          </div>
        </div>
      ) : body && (
        <div
          className="aura-user-bubble aura-selectable"
          onClick={() => setUserActionsOpen((v) => !v)}
        >
          {body}
        </div>
      )}
      {!editingUser && body && (
        <div className={'flex items-center gap-0.5 text-fg/50 transition-opacity ' + (userActionsOpen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100')}>
          <button type="button" className="aura-icon h-8 w-8" aria-label="复制我的消息" onClick={() => void copy(body)}>
            {copied ? <Check size={14} className="text-success" /> : <Copy size={14} />}
          </button>
          {props.onQuoteMessage && (
            <button type="button" className="aura-icon h-8 w-8" aria-label="引用我的消息" onClick={() => { setUserActionsOpen(false); props.onQuoteMessage?.(message); }}>
              <Quote size={14} />
            </button>
          )}
          {props.onEditUserMessage && !props.isGeneratingAny && (
            <button type="button" className="aura-icon h-8 w-8" aria-label="编辑并重发" onClick={() => { setEditDraft(body); setEditingUser(true); }}>
              <Pencil size={14} />
            </button>
          )}
        </div>
      )}
    </> : <>
      {streaming && !body && !cleanReasoning && !stepRunning && <div aria-live="polite" className="flex items-center gap-2.5 text-subhead">
        <div className="w-5 shrink-0">{props.avatar}</div><span className="aura-shimmer">{status}</span>
      </div>}
      {cleanReasoning && <ReasoningCapsule reasoning={cleanReasoning} streaming={streaming} hasBody={Boolean(body)} />}
      {steps.length > 0 && <ToolStepsPill steps={steps} />}
      {sources.length > 0 && <SourceCarousel id={sourceId} sources={sources} open={sourcesOpen}
        highlighted={highlight} onToggle={() => setSourcesOpen(!sourcesOpen)} onOpen={tryOpen} />}
      {html ? (
        <div
          className={'aura-markdown aura-selectable min-w-0 ' + (streaming ? 'aura-stream-cursor' : '')}
          onClick={(e) => {
            const target = e.target as HTMLElement;
            const copyBtn = target.closest<HTMLElement>('[data-copy-code]');
            if (copyBtn) {
              const code = copyBtn.getAttribute('data-copy-code');
              if (code) void copy(decodeURIComponent(code), copyBtn);
              return;
            }
            const toggleBtn = target.closest<HTMLElement>('[data-toggle-code]');
            if (toggleBtn) {
              const wrap = toggleBtn.closest<HTMLElement>('.aura-code-wrap');
              if (wrap) {
                const collapsed = wrap.getAttribute('data-collapsed') === 'true';
                wrap.setAttribute('data-collapsed', collapsed ? 'false' : 'true');
                toggleBtn.textContent = collapsed ? '收起代码' : '展开全部';
              }
              return;
            }
            const link = target.closest('a')?.getAttribute('href');
            if (link) { e.preventDefault(); tryOpen(link); }
          }}
          dangerouslySetInnerHTML={{ __html: html }}
        />
      ) : body && <div className="aura-selectable whitespace-pre-wrap break-words text-body">{body}</div>}
      {sources.length > 0 && !streaming && (
        <div className="flex flex-wrap gap-1.5" aria-label="信息来源">
          {sources.map((source, i) => (
            <button
              key={source.url}
              type="button"
              onClick={() => tryOpen(source.url)}
              className="aura-citation-chip max-w-[210px]"
            >
              <span className={'h-1.5 w-1.5 shrink-0 rounded-full ' + (i === 0 ? 'bg-accent' : 'bg-faint')} />
              <span className="truncate">{source.publisher || source.title || publicUrl(source.url)?.hostname}</span>
            </button>
          ))}
        </div>
      )}
      {(message.status === 'error' || message.status === 'interrupted') &&
        <p role="status" className="rounded-[14px] border border-hairline bg-s1 px-3.5 py-2.5 text-subhead text-muted">
          {message.errorText || '回复已中断'}
        </p>}
      {steps.map((s) => s.pendingAction ? <ActionCard key={s.id} step={s} locked={streaming} reduceMotion={reduceMotion}
        onApprove={(pending, showClock) => props.onApproveAction(message, s, pending, showClock)} /> :
        s.events?.length ? <details key={s.id} className="aura-card">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-callout font-medium">
            <span className="inline-flex items-center gap-2"><CalendarDays size={16} className="text-faint" /> {s.events.length} 项日程</span>
            <ChevronDown size={15} className="text-faint" />
          </summary>
          <ul className="mt-3 divide-y divide-hairline">{s.events.map((event, i) => <li key={i} className="py-2.5">
            <p className="break-words text-callout font-medium">{event.title}</p>
            <p className="mt-0.5 text-caption text-muted tabular-nums">
              {new Date(event.startMs).toLocaleDateString('zh-CN')} {event.allDay ? '全天' : time(event.startMs) + ' – ' + time(event.endMs)}
              {event.location && ' · ' + event.location}
            </p>
          </li>)}</ul>
        </details> : s.emails?.length ? <details key={s.id} className="aura-card">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-callout font-medium">
            <span className="inline-flex items-center gap-2"><Mail size={16} className="text-faint" /> 找到 {s.emails.length} 封邮件</span>
            <ChevronDown size={15} className="text-faint" />
          </summary>
          <ul className="mt-3 divide-y divide-hairline">{s.emails.map((mail, i) => <li key={i} className="py-2.5">
            <p className="break-words text-callout font-semibold">{mail.subject || '无主题'}</p>
            <p className="mt-0.5 break-words text-caption text-faint">{mail.from} {mail.date}</p>
            <p className="mt-1 whitespace-pre-wrap break-words text-subhead text-muted">{mail.snippet || mail.bodyPreview}</p>
          </li>)}</ul>
        </details> : (s.status === 'error' || (!s.sources?.length && !s.file && s.resultPreview)) &&
          <p key={s.id} className="text-caption text-faint">{s.resultPreview}</p>)}
      {seenFiles.map((file) => <FileCard key={file.relPath} name={file.name} size={file.sizeBytes}
        onClick={() => setPreview(file)} onDownload={() => fileDownload(file)} />)}
      {!streaming && (props.last || menu || message.status !== 'done') && operations}
    </>}
    {!!message.memoryBadges?.length && <MemoryPills badges={message.memoryBadges}
      onEdit={props.onOpenMemoryItem} onForget={(id) => props.onRevokeMemoryBadge(message, id)} />}
    {notice && <button className="text-caption text-muted" type="button" role="status" onClick={() => setNotice('')}>{notice}</button>}
    {details && <SpringModalSheet open title="回复详情" onClose={() => setDetails(false)} reduceMotion={reduceMotion}>
      <dl className="aura-group divide-y divide-hairline text-callout">
        {message.modelUsed && <div className="px-4 py-3"><dt className="text-caption text-faint">模型</dt><dd className="mt-0.5 break-all">{message.modelUsed}</dd></div>}
        <div className="px-4 py-3"><dt className="text-caption text-faint">时间</dt><dd className="mt-0.5 tabular-nums">{new Date(message.createdAt).toLocaleString('zh-CN')}</dd></div>
      </dl>
      {cleanReasoning && <details className="aura-card mt-3 text-callout"><summary className="cursor-pointer font-medium">思考过程</summary>
        <pre className="mt-2 whitespace-pre-wrap break-words text-subhead text-muted">{cleanReasoning}</pre>
      </details>}
    </SpringModalSheet>}
    {preview && <SpringModalSheet open title={preview.name} onClose={() => setPreview(undefined)} reduceMotion={reduceMotion}>
      <pre className="whitespace-pre-wrap break-words rounded-[14px] border border-hairline bg-s1 p-3.5 text-callout text-fg">{'preview' in preview ? preview.preview : preview.extractedText || '没有可预览的文字'}</pre>
      {'relPath' in preview && <button type="button" className="aura-primary mt-4 w-full" onClick={() => fileDownload(preview)}>保存文件</button>}
    </SpringModalSheet>}
    {!!imagePreview.length && <SpringModalSheet open title="图片" tall onClose={() => { setImagePreview([]); points.current.clear(); }} reduceMotion={reduceMotion}>
      <div className="grid h-[48dvh] touch-none place-items-center overflow-hidden rounded-[18px] bg-s2"
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); points.current.set(e.pointerId, { x: e.clientX, y: e.clientY }); }}
        onPointerUp={(e) => points.current.delete(e.pointerId)} onPointerCancel={(e) => points.current.delete(e.pointerId)}
        onPointerMove={(e) => {
          const previous = points.current.get(e.pointerId);
          const other = [...points.current].find(([id]) => id !== e.pointerId)?.[1];
          if (!previous || !other) return;
          const old = Math.hypot(previous.x - other.x, previous.y - other.y);
          const next = Math.hypot(e.clientX - other.x, e.clientY - other.y);
          points.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
          setZoom((value) => Math.max(1, Math.min(4, value * next / Math.max(1, old))));
        }}
        onDoubleClick={() => setZoom((value) => value > 1 ? 1 : 2)}>
        <img src={imagePreview[imageIndex]} alt="图片预览" draggable={false}
          className="h-full max-h-[48dvh] w-full object-contain" style={{ transform: 'scale(' + zoom + ')' }} />
      </div>
      {imagePreview.length > 1 && <div className="mt-2 flex items-center justify-center gap-4 text-subhead">
        <button type="button" aria-label="上一张" className="aura-icon" disabled={imageIndex <= 0} onClick={() => { setImageIndex(imageIndex - 1); setZoom(1); }}><ChevronLeft size={20} /></button>
        {imageIndex + 1} / {imagePreview.length}
        <button type="button" aria-label="下一张" className="aura-icon" disabled={imageIndex >= imagePreview.length - 1} onClick={() => { setImageIndex(imageIndex + 1); setZoom(1); }}><ChevronRight size={20} /></button>
      </div>}
    </SpringModalSheet>}
  </motion.article>;
}

function SourceCarousel({ id, sources, open, highlighted, onToggle, onOpen }: {
  id: string; sources: WebSource[]; open: boolean; highlighted?: number; onToggle: () => void; onOpen: (url: string) => void;
}) {
  return <section>
    <button type="button" aria-expanded={open} onClick={onToggle} className="mb-1.5 inline-flex min-h-8 items-center gap-1.5 text-caption text-faint hover:text-muted">
      <Globe size={13} /> 查阅了 {sources.length} 个来源 <ChevronDown size={13} className={'transition-transform ' + (open ? 'rotate-180' : '')} />
    </button>
    {open && <div className="no-scrollbar flex snap-x snap-mandatory gap-2.5 overflow-x-auto pb-1">
      {sources.map((source, i) => <button id={id + i} key={source.url} type="button" onClick={() => onOpen(source.url)}
        className={'flex h-[88px] w-[184px] shrink-0 snap-start flex-col justify-between overflow-hidden rounded-[16px] border border-hairline bg-s1 p-3 text-left transition-colors active:bg-s2 ' +
          (highlighted === i ? 'ring-1 ring-accent' : '')}>
        <span className="flex w-full items-center gap-1.5 text-caption text-faint">
          {source.image && publicUrl(source.image) ? <img src={source.image} alt="" loading="lazy" referrerPolicy="no-referrer"
            className="h-4 w-4 shrink-0 rounded object-cover" /> : <Globe size={13} className="shrink-0" />}
          <span className="min-w-0 flex-1 truncate">{source.publisher || publicUrl(source.url)?.hostname}</span>
          {source.number && <span className="shrink-0 rounded-full bg-s2 px-1.5 text-[10px] font-medium text-muted">{source.number}</span>}
        </span>
        <span className="line-clamp-2 text-subhead leading-snug text-fg">{source.title || source.url}</span>
        {source.publishedAt && <time className="block text-[11px] text-faint tabular-nums" dateTime={new Date(source.publishedAt).toISOString()}>
          {new Date(source.publishedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
        </time>}
      </button>)}
    </div>}
  </section>;
}
