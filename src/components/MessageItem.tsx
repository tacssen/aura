import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Browser } from '@capacitor/browser';
import { motion } from 'framer-motion';
import {
  AlarmClock, CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight, Copy, Download, FileText, Globe,
  Info, Mail, MapPin, RotateCcw, Sparkles, Volume2, VolumeX
} from 'lucide-react';
import type { AgentFile, ChatAttachment, ChatMessage, ToolExecutionStep, WebSource } from '../types';
import { auraBridge } from '../bridge/auraNative';
import { renderRichMarkdown } from '../utils/markdown';
import { resolveRenderableMediaUrl } from '../utils/fileParser';
import { scanToolText } from '../utils/toolProtocol';
import { SpringModalSheet } from './SpringModalSheet';

type Pending = NonNullable<ToolExecutionStep['pendingAction']>;
type Props = {
  message: ChatMessage; filesDirPath: string; isGeneratingAny: boolean; speakingMsgId: string | null;
  last: boolean; reduceMotion: boolean; statusHint: string; avatar: React.ReactNode;
  onRegenerate: (msg: ChatMessage) => void; onSwitchVariant: (msg: ChatMessage, index: number) => void;
  onToggleSpeak: (msg: ChatMessage) => void;
  onApproveAction: (msg: ChatMessage, step: ToolExecutionStep, pending: Pending, showClock?: boolean) => Promise<void>;
  onOpenMemoryItem: (memoryId: string) => void; onRevokeMemoryBadge: (msg: ChatMessage, memoryId: string) => void;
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

function localTimestamp(ms?: number) {
  if (ms === undefined || !Number.isFinite(ms)) return '';
  const d = new Date(ms), pad = (n: number) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}

function time(ms?: number) {
  return ms ? new Date(ms).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : '';
}

function FileCard({ name, size, note, onClick, onDownload }: {
  name: string; size: number; note?: string; onClick: () => void; onDownload?: () => void;
}) {
  const ext = name.split('.').pop()?.toUpperCase().slice(0, 5) || '文件';
  const sizeLabel = size >= 1024 * 1024 ? (size / (1024 * 1024)).toFixed(1) + ' MB' : Math.max(1, Math.round(size / 1024)) + ' KB';
  const color = ext === 'PDF' ? 'bg-danger/15 text-danger'
    : /^DOC/.test(ext) ? 'bg-blue-500/15 text-blue-600 dark:text-blue-300'
    : /^XLS|CSV$/.test(ext) ? 'bg-success/15 text-success' : 'bg-s3 text-fg/70';
  return <div className="aura-card flex w-full items-center gap-1 p-2.5">
    <button type="button" onClick={onClick} aria-label={'预览 ' + name} className="flex min-w-0 flex-1 items-center gap-3 text-left">
      <span className={'grid h-12 w-10 shrink-0 place-items-center rounded-sm text-caption font-bold ' + color}>{ext}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-callout font-medium">{name}</span>
        <span className="mt-0.5 block text-caption text-fg/55">{[note, sizeLabel].filter(Boolean).join(' · ')}</span>
      </span>
      {!onDownload && <ChevronRight size={17} className="shrink-0 text-fg/50" />}
    </button>
    {onDownload && <button type="button" className="aura-icon" aria-label="保存文件" onClick={onDownload}><Download size={19} /></button>}
  </div>;
}

function ActionCard({ step, locked, onApprove }: {
  step: ToolExecutionStep; locked: boolean; onApprove: (value: Pending, showClock?: boolean) => Promise<void>;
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
    {done && !expanded ? <button type="button" className="flex w-full min-w-0 items-center gap-2 text-left text-callout text-fg/70"
      onClick={() => setExpanded(true)}>
      {canCheckClock ? <AlarmClock size={16} className="shrink-0" /> : <Check size={16} className="shrink-0 text-success" />}
      <span className="break-words">{doneText}{isMail && step.completedAt ? ' · ' + time(step.completedAt) : ''}</span>
      {canCheckClock && <ChevronRight size={16} className="ml-auto shrink-0" />}
    </button> : <>
      <div className="flex items-start gap-3">
        {shownDate && !isMail && !isAlarm ?
          <span className="grid w-14 shrink-0 justify-items-center rounded-sm bg-s3 px-1.5 py-2 text-fg/90">
            <span className="text-caption">{shownDate.getMonth() + 1} 月</span>
            <span className="text-[22px] leading-tight font-semibold">{shownDate.getDate()}</span>
          </span> : <Icon size={19} className="mt-0.5 shrink-0 text-fg/70" />}
        <div className="min-w-0 flex-1">
          <p className="break-words text-headline">{title}</p>
          {!isMail && <p className="mt-1 text-callout text-fg/60">
            {!isAlarm && shownDate && shownDate.toLocaleDateString('zh-CN', { weekday: 'short' })} {when}
          </p>}
          {!isMail && draft.location && <p className="mt-1 flex gap-1.5 text-callout text-fg/65"><MapPin size={14} />{draft.location}</p>}
        </div>
        {!done && !editing && isMail && <span className="shrink-0 pt-0.5 text-caption text-fg/55">待发送</span>}
      </div>
      {step.conflict && !isMail && !isAlarm && !done && draft.startMs === step.pendingAction?.startMs && draft.endMs === step.pendingAction?.endMs &&
        <p className="mt-2 text-caption text-danger">与「{step.conflict}」时间重叠</p>}
      {isMail && (editing ? <div className="mt-3 space-y-2">
        <input className="aura-field" type="email" aria-label="收件人" value={draft.to || ''} onChange={(e) => patch({ to: e.target.value })} />
        <input className="aura-field" aria-label="主题" value={draft.subject || ''} onChange={(e) => patch({ subject: e.target.value })} />
        <textarea className="aura-field" rows={4} aria-label="邮件正文" value={draft.body || ''} onChange={(e) => patch({ body: e.target.value })} />
      </div> : <div className="mt-3 border-t border-line/[.06] pt-3 text-callout">
        <dl className="grid grid-cols-[2.8rem_1fr] gap-y-1">
          <dt className="text-fg/55">给</dt><dd className="break-all">{draft.to}</dd>
          <dt className="text-fg/55">主题</dt><dd className="break-words">{draft.subject || '无主题'}</dd>
        </dl>
        <div className="mt-2 rounded-md bg-s2 p-3">
          <p className={'whitespace-pre-wrap break-words text-fg/80 ' + (!expanded ? 'line-clamp-4' : '')}>{draft.body}</p>
          {(draft.body || '').length > 140 && <button type="button" className="mt-1 min-h-8 w-full text-right text-caption text-fg/60"
            onClick={() => setExpanded(!expanded)}>{expanded ? '收起' : '展开全文'}</button>}
        </div>
      </div>)}
      {receipt === 'calendar_written' && <p className="mt-3 text-caption text-fg/65">提前 10 分钟提醒</p>}
      {!isMail && editing && <div className="mt-3 space-y-2">
        <input className="aura-field" aria-label="名称" value={draft.title || ''} onChange={(e) => patch({ title: e.target.value })} />
        {isAlarm ? <input type="time" className="aura-field" aria-label="闹钟时间" value={alarm} onChange={(e) => {
          const [hour, minute] = e.target.value.split(':').map(Number);
          if (Number.isFinite(hour) && Number.isFinite(minute)) patch({ hour, minute });
        }} /> : <>
          <label className="block text-caption">开始<input type="datetime-local" className="aura-field mt-1"
            value={localTimestamp(draft.startMs)} onChange={(e) => patch({ startMs: new Date(e.target.value).getTime() })} /></label>
          <label className="block text-caption">结束<input type="datetime-local" className="aura-field mt-1"
            value={localTimestamp(draft.endMs)} onChange={(e) => patch({ endMs: new Date(e.target.value).getTime() })} /></label>
          <input className="aura-field" aria-label="地点" placeholder="地点" value={draft.location || ''} onChange={(e) => patch({ location: e.target.value })} />
        </>}
      </div>}
      {error && <p role="alert" className="mt-2 text-caption text-danger">{error}</p>}
      {done ? <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className="aura-secondary" onClick={() => setExpanded(false)}>收起</button>
        {(canCheckClock || canSubmitLegacy) && <button type="button" className="aura-primary" disabled={sending || locked}
          onClick={() => void submit(canCheckClock)}>{sending ? '处理中' : canCheckClock ? '在时钟核对' : isAlarm ? '设闹钟' : '加到日程'}</button>}
      </div> :
        <div className="mt-3 grid grid-cols-2 gap-2">
          <button type="button" className="aura-secondary" disabled={sending || locked} onClick={() => setEditing(!editing)}>
            {editing ? '完成编辑' : isMail ? '改一下' : '改时间'}
          </button>
          <button type="button" className="aura-primary" disabled={sending || locked} onClick={() => void submit()}>
            {sending ? '处理中' : isMail ? '发送' : isAlarm ? '设闹钟' : '加到日程'}
          </button>
        </div>}
    </>}
  </motion.div>;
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
    :
    first?.isPendingSuggestion ? '建议更新' : first?.updated ? '更新了' : '记住了';
  return <motion.div initial={{ opacity: 0, scale: .96 }} animate={{ opacity: 1, scale: 1 }}
    className="w-fit max-w-full rounded-md bg-accent/[.13] text-subhead text-accent">
    <button type="button" className="flex min-h-10 max-w-full items-center gap-1.5 px-3" onClick={() => setOpen(!open)}
      aria-expanded={open && Boolean(first)} disabled={!first}>
      <Sparkles size={14} className="shrink-0" />
      {first ? <>
        <span className="shrink-0">{label}</span>
        {visible.length === 1 && <span className="min-w-0 max-w-[16em] truncate">· {first.summary}</span>}
        <ChevronDown size={13} className={'shrink-0 ' + (open ? 'rotate-180' : '')} />
      </> : '忘掉了'}
    </button>
    {open && visible.length > 0 && <ul className="divide-y divide-line/[.08] px-3 pb-2">
      {visible.map((badge) => <li key={badge.memoryId} className="border-t border-line/[.08] py-2">
        <p className="break-words text-callout text-fg/80">{badge.summary}</p>
        <div className="mt-1 flex gap-1.5">
          <button type="button" className="min-h-9 rounded-full px-2.5 active:bg-accent/15" onClick={() => onEdit(badge.memoryId)}>改一下</button>
          <button type="button" className="min-h-9 rounded-full px-2.5 active:bg-accent/15" onClick={() => onForget(badge.memoryId)}>忘掉</button>
        </div>
      </li>)}
    </ul>}
  </motion.div>;
}

export function MessageItem(props: Props) {
  const { message, filesDirPath, reduceMotion } = props;
  const [details, setDetails] = useState(false);
  const [menu, setMenu] = useState(false);
  const [copied, setCopied] = useState(false);
  const [sourcesOpen, setSourcesOpen] = useState(true);
  const [highlight, setHighlight] = useState<number>();
  const [preview, setPreview] = useState<ChatAttachment | AgentFile>();
  const [imagePreview, setImagePreview] = useState<string[]>([]);
  const [imageIndex, setImageIndex] = useState(0);
  const [zoom, setZoom] = useState(1);
  const points = useRef(new Map<number, {x: number; y: number}>());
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
  const html = useMemo(() => !isUser && !streaming && body ? renderRichMarkdown(body) : '', [isUser, streaming, body]);
  const steps = message.toolSteps || [];
  const sources = steps.flatMap((s) => s.sources || []).filter((s, index, all) => publicUrl(s.url) &&
    all.findIndex((candidate) => candidate.url === s.url) === index);
  const stepRunning = steps.find((s) => s.status === 'running');
  const status = stepRunning
    ? stepRunning.toolName.includes('gmail') ? '正在查邮箱…'
      : stepRunning.toolName.includes('web') ? '正在搜索…'
      : stepRunning.toolName.includes('calendar') || stepRunning.toolName.includes('alarm') ? '在看日程…'
      : stepRunning.toolName.includes('file') ? '正在整理文件…' : '正在处理…'
    : props.statusHint;

  useEffect(() => () => { window.clearTimeout(hold.current); window.clearTimeout(timer.current); }, []);
  const copy = async (value: string) => {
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
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1300);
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
  const begin = { opacity: 0, y: 12 };
  const operations = <div className="-ml-2 flex items-center gap-1 text-fg/55">
    {body && <>
      <button type="button" className="aura-icon" onClick={() => void copy(body)} aria-label="复制回复">{copied ? <Check size={17} /> : <Copy size={17} />}</button>
      <button type="button" className="aura-icon" onClick={() => props.onToggleSpeak(message)} aria-label={audioActive ? '停止朗读' : '朗读回复'}>
        {audioActive ? <VolumeX size={18} /> : <Volume2 size={18} />}
      </button>
    </>}
    <button type="button" className="aura-icon" onClick={() => props.onRegenerate(message)} disabled={props.isGeneratingAny} aria-label="重试"><RotateCcw size={17} /></button>
    {(message.variants?.length || 0) > 1 && <>
      <button type="button" className="aura-icon" aria-label="上一版" disabled={props.isGeneratingAny || message.activeVariantIndex <= 0}
        onClick={() => props.onSwitchVariant(message, message.activeVariantIndex - 1)}><ChevronLeft size={17} /></button>
      <button type="button" className="aura-icon" aria-label="下一版" disabled={props.isGeneratingAny || message.activeVariantIndex >= message.variants.length - 1}
        onClick={() => props.onSwitchVariant(message, message.activeVariantIndex + 1)}><ChevronRight size={17} /></button>
    </>}
    {menu && <button type="button" className="aura-icon" aria-label="回复详情" onClick={() => setDetails(true)}><Info size={17} /></button>}
  </div>;

  return <motion.article initial={reduceMotion ? false : begin} animate={{ opacity: 1, y: 0 }}
    transition={reduceMotion ? { duration: 0.15 } : { type: 'spring', stiffness: 500, damping: 40, mass: 0.6 }}
    className={'min-w-0 ' + (isUser ? 'flex flex-col items-end gap-2' : 'space-y-3')}
    onContextMenu={(e) => {
      if (!isUser) {
        if (!(e.target as HTMLElement).closest('.aura-selectable')) e.preventDefault();
        setMenu(true);
      }
    }}
    onPointerDown={(e) => {
      if (isUser || streaming || (e.target as HTMLElement).closest('button, a, input, textarea, details')) return;
      origin.current = { x: e.clientX, y: e.clientY };
      window.clearTimeout(hold.current);
      hold.current = window.setTimeout(() => setMenu(true), 520);
    }}
    onPointerMove={(e) => {
      if (origin.current && Math.hypot(origin.current.x - e.clientX, origin.current.y - e.clientY) > 12) window.clearTimeout(hold.current);
    }}
    onPointerCancel={() => window.clearTimeout(hold.current)}
    onPointerUp={() => window.clearTimeout(hold.current)}>
    {isUser ? <>
      {imageUrls.length > 0 && <div className={'grid gap-2 ' + (imageUrls.length > 1 ? 'w-[78%] max-w-[320px] grid-cols-2' : 'max-w-[220px]')}>
        {imageUrls.slice(0, 4).map((src, index) => <button type="button" key={index} aria-label={'查看图片 ' + (index + 1)}
          className="relative overflow-hidden rounded-lg bg-s2" onClick={() => { setZoom(1); setImageIndex(index); setImagePreview(imageUrls); }}>
          <img src={src} alt="" className="aspect-square w-full object-cover" />
          {index === 3 && imageUrls.length > 4 && <span className="absolute inset-0 grid place-items-center bg-black/45 text-title text-white">+{imageUrls.length - 4}</span>}
        </button>)}
      </div>}
      {docs.map((doc) => <div key={doc.id} className="w-[78%] max-w-[330px]"><FileCard name={doc.name} size={doc.sizeBytes}
        note={doc.metaLabel} onClick={() => setPreview(doc)} /></div>)}
      {body && <div className="aura-selectable max-w-[78%] whitespace-pre-wrap break-words rounded-lg rounded-br-[6px] bg-s2 px-4 py-2.5 text-body">{body}</div>}
    </> : <>
      {streaming && (!body || stepRunning) && <div aria-live="polite" className="flex items-center gap-2.5 text-subhead">
        <div className="w-5 shrink-0">{props.avatar}</div><span className="aura-shimmer">{status}</span>
      </div>}
      {sources.length > 0 && <SourceCarousel id={sourceId} sources={sources} open={sourcesOpen}
        highlighted={highlight} onToggle={() => setSourcesOpen(!sourcesOpen)} onOpen={tryOpen} />}
      {html ?
        <div className="aura-markdown aura-selectable min-w-0" onClick={(e) => {
          const target = e.target as HTMLElement;
          const code = target.closest('[data-copy-code]')?.getAttribute('data-copy-code');
          if (code) { void copy(decodeURIComponent(code)); return; }
          const link = target.closest('a')?.getAttribute('href');
          if (link) { e.preventDefault(); tryOpen(link); }
        }} dangerouslySetInnerHTML={{ __html: html }} /> : body && <div className="aura-selectable whitespace-pre-wrap break-words text-body">{body}</div>}
      {sources.length > 0 && !streaming && sources.some((source) => source.number && body.includes('[' + source.number + ']')) && (
        <div className="flex flex-wrap gap-1.5" aria-label="回复引用">
          {sources.map((source, i) => source.number && body.includes('[' + source.number + ']') &&
            <button key={source.url} type="button" className="grid h-8 w-8 place-items-center rounded-full bg-s3 text-caption text-fg/90"
              aria-label={'定位来源 ' + source.number} onClick={() => {
                setSourcesOpen(true); setHighlight(i);
                window.setTimeout(() => document.getElementById(sourceId + i)?.scrollIntoView({ block: 'nearest', inline: 'center', behavior: reduceMotion ? 'instant' : 'smooth' }), 30);
                window.clearTimeout(timer.current);
                timer.current = window.setTimeout(() => setHighlight(undefined), 600);
              }}>{source.number}</button>)}
        </div>
      )}
      {(message.status === 'error' || message.status === 'interrupted') &&
        <p role="status" className="text-subhead text-fg/65">{message.errorText || '回复已中断'}</p>}
      {steps.map((s) => s.pendingAction ? <ActionCard key={s.id} step={s} locked={streaming}
        onApprove={(pending, showClock) => props.onApproveAction(message, s, pending, showClock)} /> :
        s.events?.length ? <details key={s.id} className="aura-card">
          <summary className="flex cursor-pointer list-none items-center gap-2 text-callout">
            <CalendarDays size={17} /> {s.events.length} 项日程 <ChevronDown size={15} />
          </summary>
          <ul className="mt-3 divide-y divide-line/[.06]">{s.events.map((event, i) => <li key={i} className="py-2">
            <p className="break-words text-callout font-medium">{event.title}</p>
            <p className="text-caption text-fg/60">
              {new Date(event.startMs).toLocaleDateString('zh-CN')} {event.allDay ? '全天' : time(event.startMs) + ' – ' + time(event.endMs)}
              {event.location && ' · ' + event.location}
            </p>
          </li>)}</ul>
        </details> : s.emails?.length ? <details key={s.id} className="aura-card">
          <summary className="flex cursor-pointer list-none items-center gap-2 text-callout"><Mail size={17} /> 找到 {s.emails.length} 封邮件 <ChevronDown size={15} /></summary>
          <ul className="mt-3 divide-y divide-line/[.06]">{s.emails.map((mail, i) => <li key={i} className="py-2">
            <p className="break-words text-headline">{mail.subject || '无主题'}</p>
            <p className="break-words text-caption text-fg/60">{mail.from} {mail.date}</p>
            <p className="mt-1 whitespace-pre-wrap break-words text-callout text-fg/75">{mail.snippet || mail.bodyPreview}</p>
          </li>)}</ul>
        </details> : (s.status === 'error' || (!s.sources?.length && !s.file && s.resultPreview)) &&
          <p key={s.id} className="text-caption text-fg/55">{s.resultPreview}</p>)}
      {seenFiles.map((file) => <FileCard key={file.relPath} name={file.name} size={file.sizeBytes}
        onClick={() => setPreview(file)} onDownload={() => fileDownload(file)} />)}
      {!streaming && (props.last || menu || message.status !== 'done') && operations}
    </>}
    {!!message.memoryBadges?.length && <MemoryPills badges={message.memoryBadges}
      onEdit={props.onOpenMemoryItem} onForget={(id) => props.onRevokeMemoryBadge(message, id)} />}
    {notice && <button className="text-caption text-fg/65" type="button" role="status" onClick={() => setNotice('')}>{notice}</button>}
    {details && <SpringModalSheet open title="回复详情" onClose={() => setDetails(false)} reduceMotion={reduceMotion}>
      <dl className="space-y-2 text-callout">
        {message.modelUsed && <div><dt className="text-fg/55">模型</dt><dd className="break-all">{message.modelUsed}</dd></div>}
        <div><dt className="text-fg/55">时间</dt><dd>{new Date(message.createdAt).toLocaleString('zh-CN')}</dd></div>
      </dl>
      {message.reasoning && <details className="mt-3 text-callout"><summary>思考过程</summary>
        <pre className="mt-2 whitespace-pre-wrap break-words text-fg/70">{scanToolText(message.reasoning).content}</pre>
      </details>}
    </SpringModalSheet>}
    {preview && <SpringModalSheet open title={preview.name} onClose={() => setPreview(undefined)} reduceMotion={reduceMotion}>
      <pre className="whitespace-pre-wrap break-words text-callout text-fg/80">{'preview' in preview ? preview.preview : preview.extractedText || '没有可预览的文字'}</pre>
      {'relPath' in preview && <button type="button" className="aura-primary mt-4 w-full" onClick={() => fileDownload(preview)}>保存文件</button>}
    </SpringModalSheet>}
    {!!imagePreview.length && <SpringModalSheet open title="图片" tall onClose={() => { setImagePreview([]); points.current.clear(); }} reduceMotion={reduceMotion}>
      <div className="grid h-[48dvh] touch-none place-items-center overflow-hidden rounded-lg bg-s2"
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
    <button type="button" aria-expanded={open} onClick={onToggle} className="flex min-h-9 items-center gap-1.5 text-subhead text-fg/60">
      <Globe size={15} /> 查了 {sources.length} 个网页 <ChevronDown size={14} className={open ? 'rotate-180' : ''} />
    </button>
    {open && <div className="no-scrollbar flex snap-x snap-mandatory gap-2 overflow-x-auto pb-1">
      {sources.map((source, i) => <button id={id + i} key={source.url} type="button" onClick={() => onOpen(source.url)}
        className={'flex h-[84px] w-[168px] shrink-0 snap-start flex-col justify-between overflow-hidden rounded-md bg-s2 p-3 text-left active:bg-s3 ' +
          (highlighted === i ? 'ring-1 ring-inset ring-accent' : '')}>
        <span className="flex w-full items-center gap-1.5 text-caption text-fg/55">
          {source.image && publicUrl(source.image) ? <img src={source.image} alt="" loading="lazy" referrerPolicy="no-referrer"
            className="h-4 w-4 shrink-0 rounded object-cover" /> : <Globe size={14} className="shrink-0" />}
          <span className="min-w-0 truncate">{source.publisher || publicUrl(source.url)?.hostname}</span>
        </span>
        <span className="line-clamp-2 text-subhead">{source.title || source.url}</span>
        {source.publishedAt && <time className="mt-1 block text-caption text-fg/55" dateTime={new Date(source.publishedAt).toISOString()}>
          {new Date(source.publishedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
        </time>}
      </button>)}
    </div>}
  </section>;
}
