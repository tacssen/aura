import { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Ellipsis, Lock, Plus, Search, Star } from 'lucide-react';
import type { MemoryCategory, MemoryItem, RoleProfile } from '../types';
import { SpringModalSheet } from './SpringModalSheet';
import { AuraSelectField } from './AuraControls';

const categoryNames: Record<MemoryCategory, string> = {
  about_me: '关于我', preference: '偏好', recent: '近况', agreement: '约定'
};

export function MemoryDrawerModal({ open, role, memories, highlightMemoryId, notice, onSaveMemory, onClose }: {
  open: boolean; role: RoleProfile; memories: MemoryItem[];
  highlightMemoryId?: string | null; notice?: string; onSaveMemory: (memory: MemoryItem) => Promise<void>; onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'starred' | MemoryCategory>('all');
  const [editing, setEditing] = useState<MemoryItem | null>(null);
  const [actions, setActions] = useState<string | null>(null);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const filtered = useMemo(() => memories.filter((m) => {
    if (m.status !== 'active' || (m.expiresAt && m.expiresAt <= Date.now())) return false;
    if (filter === 'starred' && !m.starred) return false;
    if (filter !== 'all' && filter !== 'starred' && m.category !== filter) return false;
    return (m.content + ' ' + m.subjectKey).toLowerCase().includes(query.trim().toLowerCase());
  }), [memories, filter, query]);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setFilter('all');
    setStatus('');
    setEditing(null);
    setActions(null);
  }, [open]);
  useEffect(() => {
    if (open && highlightMemoryId) {
      const existing = memories.find((m) => m.id === highlightMemoryId && m.status === 'active');
      if (existing) setEditing(existing);
    }
  }, [open, highlightMemoryId]);

  const perform = async (memory: MemoryItem, label?: string) => {
    setBusy(true);
    setStatus('');
    try { await onSaveMemory(memory); if (label) setStatus(label); setEditing(null); setActions(null); }
    catch { setStatus('记忆暂未保存'); }
    finally { setBusy(false); }
  };
  const newRecord = () => {
    const now = Date.now();
    setEditing({
      id: 'mem_' + crypto.randomUUID(), roleId: role.id, category: 'about_me', content: '', sourceQuote: '',
      subjectKey: '', temporalType: 'permanent', expiresAt: 0, starred: false, userLocked: true,
      version: 1, status: 'active', createdAt: now, updatedAt: now
    });
  };
  const forget = (memory: MemoryItem) => void perform({
    ...memory, content: '', sourceQuote: '', sourceMsgId: undefined, sourceSessionId: undefined,
    pendingSuggestion: undefined, status: 'revoked'
  }, '已忘掉');

  return <SpringModalSheet open={open} title="记忆" tall onClose={onClose}>
    {editing ? <div className="space-y-4">
      <label className="block text-callout">内容<textarea rows={5} className="aura-field mt-1"
        value={editing.content} onChange={(e) => setEditing({ ...editing, content: e.target.value })} /></label>
      <div className="aura-row rounded-md bg-s2/75">
        <span>分类</span>
        <div className="max-w-[60%]">
          <AuraSelectField
            compact
            title="记忆分类"
            value={editing.category}
            options={(Object.entries(categoryNames) as Array<[MemoryCategory, string]>).map(([id, name]) => ({
              value: id,
              label: name
            }))}
            onChange={(category) => setEditing({ ...editing, category })}
          />
        </div>
      </div>
      {editing.sourceQuote && <blockquote className="rounded-md bg-s2 px-4 py-3 text-callout text-fg/65">{editing.sourceQuote}</blockquote>}
      <div className="grid grid-cols-2 gap-2">
        <button type="button" className="aura-secondary" onClick={() => setEditing(null)}>返回</button>
        <button type="button" disabled={busy || !editing.content.trim()} className="aura-primary"
          onClick={() => void perform({ ...editing, content: editing.content.trim(),
            subjectKey: editing.subjectKey || editing.content.trim().slice(0, 20), userLocked: true })}>保存</button>
      </div>
    </div> : <>
      <div className="flex items-center gap-2">
        <label className="flex min-w-0 flex-1 items-center gap-2 rounded-full bg-s2 px-3 text-fg/60">
          <Search size={17} className="shrink-0" /><input className="min-h-11 w-full bg-transparent text-body" type="search"
            placeholder="搜索" aria-label="搜索记忆" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <button type="button" className="aura-icon bg-s2" aria-label="添加记忆" onClick={newRecord}><Plus size={20} /></button>
      </div>
      <div className="no-scrollbar my-3 flex gap-1.5 overflow-x-auto pb-1">
        {([['all', '全部'], ['starred', '星标'], ...Object.entries(categoryNames)] as [typeof filter, string][])
          .map(([id, text]) => <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}
            className={'min-h-8 shrink-0 rounded-full border px-3.5 text-subhead transition-colors ' + (filter === id ? 'border-fg/25 bg-s2 font-semibold text-fg' : 'border-hairline bg-s1 text-fg/65 active:bg-s2')}>{text}</button>)}
      </div>
      {!filtered.length && <div className="grid min-h-40 place-items-center text-callout text-fg/55">
        <div className="flex flex-col items-center gap-2"><BookOpen size={22} />{query ? '没有找到记忆' : '还没有记忆'}</div>
      </div>}
      {filtered.length > 0 && <div className="aura-group divide-y divide-hairline">
        {filtered.map((m) => <article key={m.id}
          onTouchStart={(event) => {
            const touch = event.touches[0];
            touchStart.current = touch ? { x: touch.clientX, y: touch.clientY } : null;
          }}
          onTouchEnd={(event) => {
            const start = touchStart.current, touch = event.changedTouches[0];
            touchStart.current = null;
            if (!start || !touch || Math.abs(touch.clientY - start.y) > 35) return;
            if (start.x - touch.clientX > 50) setActions(m.id);
            else if (touch.clientX - start.x > 50) setActions(null);
          }}>
          <div className="flex min-h-[76px] items-center gap-1 px-3.5 py-2.5">
            <button type="button" className="min-w-0 flex-1 text-left" onClick={() => {
              if (actions === m.id) setActions(null);
              else setEditing(m);
            }}>
              <span className="flex items-center gap-1.5 text-caption text-fg/50">{categoryNames[m.category]}
                {m.userLocked && <Lock size={13} aria-label="已锁定" />}
                {m.pendingSuggestion && <span className="text-fg/65">· 建议更新</span>}
              </span>
              <span className="mt-1 line-clamp-2 break-words text-callout">{m.content}</span>
            </button>
            <button type="button" aria-label={m.starred ? '取消星标' : '星标'} aria-pressed={m.starred}
              className="aura-icon" disabled={busy} onClick={() => void perform({ ...m, starred: !m.starred, userLocked: !m.starred || m.userLocked })}>
              <Star size={19} className={m.starred ? 'fill-current text-accent' : ''} />
            </button>
            <button type="button" aria-label="记忆操作" aria-expanded={actions === m.id} className="aura-icon"
              onClick={() => setActions((current) => current === m.id ? null : m.id)}><Ellipsis size={18} /></button>
          </div>
          {actions === m.id && <div className="space-y-2 bg-s2 px-3.5 pb-2">
            {m.pendingSuggestion && <div className="pt-3">
              <p className="text-caption text-fg/55">建议更新</p>
              <p className="mt-1 text-callout">{m.pendingSuggestion.proposedContent}</p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <button type="button" className="aura-secondary" disabled={busy}
                  onClick={() => void perform({ ...m, pendingSuggestion: undefined })}>保留原文</button>
                <button type="button" className="aura-primary" disabled={busy} onClick={() => void perform({
                  ...m, content: m.pendingSuggestion!.proposedContent, sourceQuote: m.pendingSuggestion!.sourceQuote,
                  sourceSessionId: m.pendingSuggestion!.sourceSessionId, sourceMsgId: undefined, pendingSuggestion: undefined
                })}>使用更新</button>
              </div>
            </div>}
            <div className="flex items-center justify-end gap-2">
              <button type="button" className="min-h-11 px-2 text-subhead" onClick={() => setEditing(m)}>改一下</button>
              <button type="button" className="min-h-11 px-2 text-subhead text-danger" disabled={busy} onClick={() => forget(m)}>忘掉</button>
            </div>
          </div>}
        </article>)}
      </div>}
    </>}
    {(status || notice) && <p role="status" className="mt-3 text-callout text-fg/65">{status || notice}</p>}
  </SpringModalSheet>;
}
