import { useMemo, useState } from 'react';
import { CalendarDays, Check, ChevronDown, Clock, Minus, Plus } from 'lucide-react';
import { SpringModalSheet } from './SpringModalSheet';

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  description?: string;
}

/**
 * 替代原生 <select> 的温润纸感底部选择器按钮与面板
 */
export function AuraSelectField<T extends string>({
  title,
  value,
  options,
  placeholder = '请选择',
  reduceMotion,
  compact = false,
  onChange
}: {
  title: string;
  value: T;
  options: SelectOption<T>[];
  placeholder?: string;
  reduceMotion?: boolean;
  compact?: boolean;
  onChange: (next: T) => void;
}) {
  const [open, setOpen] = useState(false);
  const current = options.find((o) => o.value === value);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={
          compact
            ? 'inline-flex min-h-10 max-w-full items-center gap-1.5 rounded-full border border-hairline bg-s2 px-3.5 text-subhead text-fg/90 active:bg-s3'
            : 'flex min-h-[44px] w-full items-center justify-between gap-2 rounded-[14px] border border-hairline bg-s1 px-3.5 py-2 text-left text-callout text-fg/90 active:bg-s2'
        }
      >
        <span className="min-w-0 truncate">{current?.label || placeholder}</span>
        <ChevronDown size={15} className="shrink-0 text-fg/50" />
      </button>

      <SpringModalSheet open={open} title={title} reduceMotion={reduceMotion} onClose={() => setOpen(false)}>
        <div className="aura-group divide-y divide-hairline">
          {options.map((opt) => {
            const active = opt.value === value;
            return (
              <button
                key={opt.value || '__empty__'}
                type="button"
                aria-selected={active}
                onClick={() => {
                  onChange(opt.value);
                  setOpen(false);
                }}
                className="aura-row active:bg-s2/80"
              >
                <span className="min-w-0 flex-1">
                  <span className={'block truncate ' + (active ? 'font-semibold text-fg' : 'text-fg/85')}>
                    {opt.label}
                  </span>
                  {opt.description && (
                    <span className="mt-0.5 block text-caption text-fg/55">{opt.description}</span>
                  )}
                </span>
                {active && <Check size={18} className="shrink-0 text-accent" />}
              </button>
            );
          })}
        </div>
      </SpringModalSheet>
    </>
  );
}

/**
 * 替代 window.confirm 的极简确认底部面板
 */
export function AuraConfirmSheet({
  open,
  title,
  message,
  confirmLabel = '确认',
  cancelLabel = '取消',
  danger = false,
  busy = false,
  reduceMotion,
  onConfirm,
  onClose
}: {
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  busy?: boolean;
  reduceMotion?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <SpringModalSheet open={open} title={title} reduceMotion={reduceMotion} onClose={() => { if (!busy) onClose(); }}>
      <p className="text-callout leading-relaxed text-fg/75">{message}</p>
      <div className="mt-5 grid grid-cols-2 gap-2.5">
        <button type="button" className="aura-secondary" disabled={busy} onClick={onClose}>
          {cancelLabel}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onConfirm}
          className={
            danger
              ? 'inline-flex min-h-11 items-center justify-center rounded-full bg-danger px-4 py-2 text-callout font-medium text-white active:opacity-90 disabled:opacity-40'
              : 'aura-primary'
          }
        >
          {busy ? '处理中' : confirmLabel}
        </button>
      </div>
    </SpringModalSheet>
  );
}

function pad2(n: number): string {
  return String(Math.max(0, Math.floor(n))).padStart(2, '0');
}

/**
 * 替代原生 <input type="time"> 与 <input type="datetime-local"> 的高质感日期时间选择器
 */
export function AuraDateTimePicker({
  mode,
  label,
  timestampMs,
  hour,
  minute,
  reduceMotion,
  onChangeTimestamp,
  onChangeTime
}: {
  mode: 'datetime' | 'time';
  label: string;
  timestampMs?: number;
  hour?: number;
  minute?: number;
  reduceMotion?: boolean;
  onChangeTimestamp?: (ms: number) => void;
  onChangeTime?: (hour: number, minute: number) => void;
}) {
  const [open, setOpen] = useState(false);

  const initialDate = useMemo(() => {
    const d = timestampMs && Number.isFinite(timestampMs) ? new Date(timestampMs) : new Date();
    return d;
  }, [timestampMs]);

  const [draftDate, setDraftDate] = useState<Date>(initialDate);
  const [draftHour, setDraftHour] = useState<number>(mode === 'time' ? (hour ?? 8) : initialDate.getHours());
  const [draftMinute, setDraftMinute] = useState<number>(mode === 'time' ? (minute ?? 0) : initialDate.getMinutes());

  const openPicker = () => {
    const d = timestampMs && Number.isFinite(timestampMs) ? new Date(timestampMs) : new Date();
    setDraftDate(d);
    setDraftHour(mode === 'time' ? (hour ?? 8) : d.getHours());
    setDraftMinute(mode === 'time' ? (minute ?? 0) : d.getMinutes());
    setOpen(true);
  };

  const dayOptions = useMemo(() => {
    const base = new Date();
    base.setHours(0, 0, 0, 0);
    return Array.from({ length: 14 }, (_, offset) => {
      const d = new Date(base);
      d.setDate(base.getDate() + offset);
      const tag = offset === 0 ? '今天' : offset === 1 ? '明天' : offset === 2 ? '后天'
        : d.toLocaleDateString('zh-CN', { weekday: 'short' });
      return {
        key: `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`,
        date: d,
        tag,
        dayText: `${d.getMonth() + 1}/${d.getDate()}`
      };
    });
  }, []);

  const displayValue = mode === 'time'
    ? `${pad2(hour ?? 0)}:${pad2(minute ?? 0)}`
    : timestampMs && Number.isFinite(timestampMs)
    ? new Date(timestampMs).toLocaleString('zh-CN', {
        month: 'numeric', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit'
      })
    : '选择时间';

  const apply = () => {
    if (mode === 'time') {
      onChangeTime?.(draftHour, draftMinute);
    } else {
      const next = new Date(draftDate);
      next.setHours(draftHour, draftMinute, 0, 0);
      onChangeTimestamp?.(next.getTime());
    }
    setOpen(false);
  };

  const stepHour = (delta: number) => setDraftHour((h) => (h + delta + 24) % 24);
  const stepMinute = (delta: number) => setDraftMinute((m) => (m + delta + 60) % 60);

  return (
    <>
      <button
        type="button"
        onClick={openPicker}
        className="flex min-h-[44px] w-full items-center justify-between gap-2 rounded-[14px] border border-hairline bg-s1 px-3.5 py-2 text-left text-callout text-fg/90 active:bg-s2"
      >
        <span className="inline-flex items-center gap-2 text-fg/60">
          {mode === 'time' ? <Clock size={15} /> : <CalendarDays size={15} />}
          <span>{label}</span>
        </span>
        <span className="font-medium tabular-nums text-fg/90">{displayValue}</span>
      </button>

      <SpringModalSheet open={open} title={label} reduceMotion={reduceMotion} onClose={() => setOpen(false)}>
        <div className="space-y-5">
          {mode === 'datetime' && (
            <div>
              <p className="mb-2 text-caption text-fg/55">选择日期</p>
              <div className="no-scrollbar flex gap-2 overflow-x-auto pb-1">
                {dayOptions.map((item) => {
                  const selected =
                    draftDate.getFullYear() === item.date.getFullYear() &&
                    draftDate.getMonth() === item.date.getMonth() &&
                    draftDate.getDate() === item.date.getDate();
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => setDraftDate(item.date)}
                      className={
                        'flex min-w-[64px] shrink-0 flex-col items-center rounded-md border px-3 py-2 text-center transition-colors ' +
                        (selected
                          ? 'border-fg/25 bg-s2 font-semibold text-fg'
                          : 'border-hairline bg-s1 text-fg/70 active:bg-s2')
                      }
                    >
                      <span className="text-caption opacity-80">{item.tag}</span>
                      <span className="mt-0.5 text-subhead font-semibold tabular-nums">{item.dayText}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div>
            <p className="mb-2 text-caption text-fg/55">调整时间</p>
            <div className="grid grid-cols-2 gap-3">
              <div className="aura-card flex flex-col items-center gap-2 py-3">
                <span className="text-caption text-fg/50">小时</span>
                <div className="flex items-center gap-3">
                  <button type="button" aria-label="减一小时" className="aura-icon h-9 w-9 bg-s2" onClick={() => stepHour(-1)}>
                    <Minus size={16} />
                  </button>
                  <span className="w-10 text-center text-[24px] font-semibold tabular-nums">{pad2(draftHour)}</span>
                  <button type="button" aria-label="加一小时" className="aura-icon h-9 w-9 bg-s2" onClick={() => stepHour(1)}>
                    <Plus size={16} />
                  </button>
                </div>
              </div>

              <div className="aura-card flex flex-col items-center gap-2 py-3">
                <span className="text-caption text-fg/50">分钟</span>
                <div className="flex items-center gap-3">
                  <button type="button" aria-label="减五分钟" className="aura-icon h-9 w-9 bg-s2" onClick={() => stepMinute(-5)}>
                    <Minus size={16} />
                  </button>
                  <span className="w-10 text-center text-[24px] font-semibold tabular-nums">{pad2(draftMinute)}</span>
                  <button type="button" aria-label="加五分钟" className="aura-icon h-9 w-9 bg-s2" onClick={() => stepMinute(5)}>
                    <Plus size={16} />
                  </button>
                </div>
              </div>
            </div>

            <div className="mt-3 flex flex-wrap gap-1.5">
              {([
                [8, 0, '08:00'],
                [9, 30, '09:30'],
                [14, 0, '14:00'],
                [18, 30, '18:30'],
                [21, 0, '21:00']
              ] as const).map(([h, m, text]) => (
                <button
                  key={text}
                  type="button"
                  onClick={() => { setDraftHour(h); setDraftMinute(m); }}
                  className={
                    'min-h-8 rounded-full border px-3 text-caption tabular-nums transition-colors ' +
                    (draftHour === h && draftMinute === m
                      ? 'border-fg/25 bg-s2 font-semibold text-fg'
                      : 'border-hairline bg-s1 text-fg/65 active:bg-s2')
                  }
                >
                  {text}
                </button>
              ))}
            </div>
          </div>

          <button type="button" className="aura-primary w-full" onClick={apply}>
            确定时间
          </button>
        </div>
      </SpringModalSheet>
    </>
  );
}
