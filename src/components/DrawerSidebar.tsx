import { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { Pin, Search, Settings, Trash2, UserRound } from 'lucide-react';
import type { ChatSession } from '../types';

type Props = {
  open: boolean; sessions: ChatSession[]; activeSessionId: string | null; searchQuery: string; userName: string;
  reduceMotion: boolean; onSearchChange: (value: string) => void; onClose: () => void;
  onSelectSession: (id: string) => void; onSettings: () => void;
  onTogglePin: (session: ChatSession) => Promise<void>; onRenameSession: (session: ChatSession, title: string) => Promise<void>;
  onDeleteSession: (session: ChatSession) => void;
  undo?: () => void;
};

export function DrawerSidebar(props: Props) {
  const { open, sessions, activeSessionId, searchQuery, reduceMotion, onSearchChange, onClose, onSelectSession } = props;
  const [context, setContext] = useState<ChatSession | null>(null);
  const [revealed, setRevealed] = useState<string | null>(null);
  const [rename, setRename] = useState<string | null>(null);
  const timer = useRef<number>();
  const down = useRef<{ x: number; y: number; id: string }>();
  const cancelledClick = useRef(false);

  useEffect(() => {
    if (open) return;
    window.clearTimeout(timer.current);
    setContext(null);
    setRevealed(null);
    setRename(null);
  }, [open]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  if (!open) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const start = today.getTime();
  const recent = new Date(today);
  recent.setDate(today.getDate() - 6);
  const sorted = sessions.slice().sort((a, b) => b.updatedAt - a.updatedAt);
  const groups = [
    { name: '置顶', entries: sorted.filter((s) => s.pinned) },
    { name: '今天', entries: sorted.filter((s) => !s.pinned && s.updatedAt >= start) },
    { name: '过去 7 天', entries: sorted.filter((s) => !s.pinned && s.updatedAt < start && s.updatedAt >= recent.getTime()) },
    { name: '更早', entries: sorted.filter((s) => !s.pinned && s.updatedAt < recent.getTime()) }
  ];

  return <div className="fixed inset-0 z-40" onKeyDown={(event) => {
    if (event.key === 'Escape') { if (context) setContext(null); else onClose(); }
  }}>
    <motion.div aria-hidden="true" initial={{ opacity: 0 }} animate={{ opacity: 1 }} onClick={onClose}
      className="absolute inset-0 bg-[#141413]/35 backdrop-blur-[1.5px]" />
    <motion.aside aria-label="历史对话" role="dialog" aria-modal="true"
      initial={reduceMotion ? { opacity: 0 } : { x: '-100%' }} animate={{ opacity: 1, x: 0 }}
      transition={reduceMotion ? { duration: 0.15 } : { type: 'spring', stiffness: 380, damping: 38, mass: 0.9 }}
      className="relative flex h-full w-[84vw] max-w-[336px] flex-col border-r border-hairline bg-canvas px-4 text-fg"
      style={{ paddingTop: 'calc(var(--safe-top) + 12px)', paddingBottom: 'max(var(--safe-bottom), 8px)' }}>
      <label className="mb-4 flex min-h-10 shrink-0 items-center gap-2 rounded-full border border-hairline bg-s1 px-3.5 text-faint">
        <Search size={16} />
        <input type="search" aria-label="搜索历史" placeholder="搜索对话" value={searchQuery}
          onChange={(e) => onSearchChange(e.target.value)} className="min-h-10 w-full bg-transparent text-callout text-fg placeholder:text-faint outline-none" />
      </label>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain">
        {groups.map(({ name, entries }) => entries.length > 0 && <section key={name}>
          <h2 className="mb-1 px-3 text-subhead text-fg/55">{name}</h2>
          {entries.map((session) => <div key={session.id} className="relative flex min-h-11 w-full items-stretch">
            <button type="button" aria-current={activeSessionId === session.id ? 'page' : undefined}
              className={'min-w-0 flex-1 touch-pan-y truncate rounded-md px-3 text-left text-callout ' +
                (activeSessionId === session.id ? 'bg-s2 font-medium' : 'active:bg-s2')}
              onContextMenu={(e) => { e.preventDefault(); setContext(session); }}
              onPointerDown={(e) => {
                cancelledClick.current = false;
                down.current = { x: e.clientX, y: e.clientY, id: session.id };
                window.clearTimeout(timer.current);
                timer.current = window.setTimeout(() => {
                  cancelledClick.current = true;
                  setContext(session);
                }, 525);
              }}
              onPointerMove={(e) => {
                const at = down.current;
                if (!at) return;
                const dx = e.clientX - at.x, dy = e.clientY - at.y;
                if (Math.abs(dx) + Math.abs(dy) > 12) window.clearTimeout(timer.current);
                if (dx < -44 && Math.abs(dx) > 1.3 * Math.abs(dy)) {
                  cancelledClick.current = true;
                  setRevealed(session.id);
                } else if (dx > 40 && Math.abs(dx) > 1.3 * Math.abs(dy)) {
                  cancelledClick.current = true;
                  if (revealed) setRevealed(null);
                }
              }}
              onPointerUp={() => { window.clearTimeout(timer.current); down.current = undefined; }}
              onPointerCancel={() => { window.clearTimeout(timer.current); down.current = undefined; }}
              onPointerLeave={() => { window.clearTimeout(timer.current); down.current = undefined; }}
              onClick={() => {
                if (cancelledClick.current) { cancelledClick.current = false; return; }
                if (revealed) { setRevealed(null); return; }
                onSelectSession(session.id);
                onClose();
              }}>{session.title}</button>
            {revealed === session.id && <>
              <button type="button" className="aura-icon" aria-label={session.pinned ? '取消置顶' : '置顶'}
                onClick={() => { void props.onTogglePin(session); setRevealed(null); }}><Pin size={18} /></button>
              <button type="button" className="aura-icon text-danger" aria-label="删除对话"
                onClick={() => { props.onDeleteSession(session); setRevealed(null); }}><Trash2 size={18} /></button>
            </>}
          </div>)}
        </section>)}
        {!sessions.length && <p className="px-3 py-4 text-callout text-fg/55">{searchQuery ? '没有找到对话' : '还没有对话'}</p>}
      </div>
      {context && <div className="absolute inset-x-4 bottom-[calc(var(--safe-bottom)+72px)] z-10 rounded-lg bg-s2 p-2 shadow-lg">
        {rename === null ? <>
          <button type="button" className="aura-row" onClick={() => {
            void props.onTogglePin(context); setContext(null);
          }}>{context.pinned ? '取消置顶' : '置顶'}</button>
          <button type="button" className="aura-row" onClick={() => setRename(context.title)}>重命名</button>
          <button type="button" className="aura-row text-danger" onClick={() => {
            props.onDeleteSession(context); setContext(null);
          }}>删除</button>
        </> : <form className="p-2" onSubmit={(e) => {
          e.preventDefault();
          if (rename.trim()) void props.onRenameSession(context, rename.trim()).then(() => { setRename(null); setContext(null); });
        }}>
          <input className="aura-field bg-s1" aria-label="对话标题" value={rename} maxLength={80}
            onChange={(e) => setRename(e.target.value)} />
          <div className="mt-2 flex justify-end gap-2">
            <button type="button" className="aura-secondary" onClick={() => setRename(null)}>返回</button>
            <button type="submit" className="aura-primary" disabled={!rename.trim()}>保存</button>
          </div>
        </form>}
      </div>}
      {props.undo && <button type="button" className="aura-secondary mb-2 w-full" onClick={props.undo}>已删除 · 撤销</button>}
      <button type="button" aria-label="设置" onClick={() => { onClose(); props.onSettings(); }}
        className="mt-2 flex min-h-14 shrink-0 items-center gap-3 border-t border-hairline px-1 text-callout">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-s3 text-subhead font-semibold text-fg/80">
          {Array.from(props.userName)[0] || <UserRound size={17} />}
        </span>
        <span className="min-w-0 flex-1 truncate text-left">{props.userName || '设置'}</span><Settings size={20} />
      </button>
    </motion.aside>
  </div>;
}
