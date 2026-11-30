import { useEffect, useRef, useState } from "react";
import { Check, MessageSquare, PenLine, RotateCcw, Send, ThumbsUp, Trash2 } from "lucide-react";
import { COMMENT_TYPES, anchorLabel, type CommentType, type DocComment } from "../../shared/docComments";

const when = (ms: number) => {
  const d = new Date(ms); const now = new Date();
  const same = d.toDateString() === now.toDateString();
  return same ? d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" }) : d.toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
};
const ICON = { fix: PenLine, great: ThumbsUp, note: MessageSquare } as const;

export interface CommentsPanelProps {
  comments: DocComment[];
  active: string | null;
  onActivate: (id: string | null) => void;
  meUid: string;
  /** Может ли отметить решённым (кроме автора комментария — он может всегда). */
  canModerate: boolean;
  canComment: boolean;
  lost?: Set<string>;
  /** Комментарий ко всему файлу (без выделения). */
  onFileComment?: (type: CommentType, text: string) => Promise<boolean>;
  onReply: (id: string, text: string) => Promise<boolean>;
  onResolve: (id: string, resolved: boolean) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  hint?: string;
}

/** Комментарии справа: открытые сверху, решённые — по кнопке. */
export default function CommentsPanel(p: CommentsPanelProps) {
  const [showDone, setShowDone] = useState(false);
  const open = p.comments.filter(c => !c.resolved);
  const done = p.comments.filter(c => c.resolved);
  const list = showDone ? [...open, ...done] : open;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-color)] px-3 py-2.5">
        <div className="text-sm font-semibold text-[var(--text-main)]">Комментарии{open.length ? ` · ${open.length}` : ""}</div>
        {done.length > 0 && <button type="button" onClick={() => setShowDone(v => !v)} className="text-xs text-[var(--text-muted)] hover:text-[var(--text-main)]">{showDone ? "Скрыть решённые" : `Решённые · ${done.length}`}</button>}
      </div>
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
        {p.canComment && p.onFileComment && <FileComposer onSend={p.onFileComment} />}
        {!list.length && <div className="px-1 py-6 text-center text-sm text-[var(--text-muted)]">{p.hint || (p.canComment ? "Выделите текст, чтобы оставить комментарий" : "Комментариев нет")}</div>}
        {list.map(c => <Card key={c.id} c={c} {...p} />)}
      </div>
    </div>
  );
}

function FileComposer({ onSend }: { onSend: (type: CommentType, text: string) => Promise<boolean> }) {
  const [type, setType] = useState<CommentType | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const go = async (t: CommentType, body: string) => { setBusy(true); try { if (await onSend(t, body)) { setType(null); setText(""); } } finally { setBusy(false); } };
  return (
    <div className="rounded-xl border border-dashed border-[var(--border-color)] p-2">
      {!type ? (
        <div className="flex gap-1">
          {(["fix", "great", "note"] as CommentType[]).map(t => {
            const I = ICON[t];
            return <button key={t} type="button" disabled={busy} onClick={() => (t === "great" ? void go("great", "") : setType(t))} className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg px-1.5 py-1.5 text-xs font-medium disabled:opacity-50" style={{ background: COMMENT_TYPES[t].mark, color: COMMENT_TYPES[t].tone }}><I className="h-3.5 w-3.5" />{COMMENT_TYPES[t].label}</button>;
          })}
        </div>
      ) : (
        <form className="space-y-1.5" onSubmit={e => { e.preventDefault(); void go(type, text); }}>
          <textarea autoFocus rows={3} value={text} onChange={e => setText(e.target.value)} placeholder={type === "fix" ? "Что исправить в файле" : "Комментарий ко всему файлу"}
            className="w-full resize-none rounded-lg border border-[var(--border-color)] bg-transparent px-2 py-1.5 text-sm text-[var(--text-main)] outline-none focus:border-[var(--accent)]" />
          <div className="flex justify-end gap-1.5">
            <button type="button" onClick={() => setType(null)} className="rounded-lg px-2 py-1 text-xs text-[var(--text-muted)]">Отмена</button>
            <button type="submit" disabled={busy || (type === "note" && !text.trim())} className="rounded-lg bg-[var(--accent)] px-2.5 py-1 text-xs font-medium text-white disabled:opacity-50">Отправить</button>
          </div>
        </form>
      )}
    </div>
  );
}

function Card({ c, active, onActivate, meUid, canModerate, canComment, lost, onReply, onResolve, onDelete }: { c: DocComment } & CommentsPanelProps) {
  const t = COMMENT_TYPES[c.type];
  const I = ICON[c.type];
  const on = active === c.id;
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (on) ref.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }); }, [on]);
  const mine = c.author.uid === meUid;
  const where = anchorLabel(c.anchor);
  const send = async () => { if (!reply.trim()) return; setBusy(true); try { if (await onReply(c.id, reply.trim())) setReply(""); } finally { setBusy(false); } };
  return (
    <div ref={ref} onClick={() => onActivate(on ? null : c.id)}
      className={`cursor-pointer rounded-xl border bg-[var(--bg-surface)] p-2.5 text-sm transition ${on ? "border-[var(--accent)] shadow-md" : "border-[var(--border-color)] hover:border-[var(--text-muted)]"} ${c.resolved ? "opacity-60" : ""}`}
      style={{ borderLeft: `3px solid ${t.tone}` }}>
      <div className="flex items-center gap-1.5">
        <span className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-semibold" style={{ background: t.mark, color: t.tone }}><I className="h-3 w-3" />{t.label}</span>
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-[var(--text-main)]">{c.author.name}</span>
        <span className="shrink-0 text-[11px] text-[var(--text-muted)]">{when(c.at)}</span>
      </div>
      {where && <div className="mt-1.5 line-clamp-2 border-l-2 border-[var(--border-color)] pl-2 text-xs italic text-[var(--text-muted)]">«{where}»{lost?.has(c.id) && <span className="ml-1 not-italic text-amber-600">· фрагмент изменён</span>}</div>}
      {c.text && <div className="mt-1.5 whitespace-pre-wrap text-[var(--text-main)]">{c.text}</div>}
      {c.replies.map(r => (
        <div key={r.id} className="mt-2 rounded-lg bg-[var(--bg-surface-hover)] px-2 py-1.5">
          <div className="flex justify-between gap-2 text-[11px] text-[var(--text-muted)]"><span className="truncate font-medium text-[var(--text-main)]">{r.author.name}</span><span>{when(r.at)}</span></div>
          <div className="whitespace-pre-wrap text-[13px] text-[var(--text-main)]">{r.text}</div>
        </div>
      ))}
      {c.resolved && <div className="mt-1.5 text-[11px] text-emerald-700">Решено · {c.resolved.by.name}</div>}
      {on && (
        <div className="mt-2 space-y-1.5" onClick={e => e.stopPropagation()}>
          {canComment && (
            <div className="flex gap-1">
              <input value={reply} onChange={e => setReply(e.target.value)} onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(); } }} placeholder="Ответить"
                className="min-w-0 flex-1 rounded-lg border border-[var(--border-color)] bg-transparent px-2 py-1 text-sm text-[var(--text-main)] outline-none focus:border-[var(--accent)]" />
              <button type="button" disabled={busy || !reply.trim()} onClick={() => void send()} aria-label="Отправить" className="rounded-lg bg-[var(--accent)] px-2 text-white disabled:opacity-40"><Send className="h-3.5 w-3.5" /></button>
            </div>
          )}
          <div className="flex gap-1">
            {(mine || canModerate) && (c.resolved
              ? <button type="button" onClick={() => void onResolve(c.id, false)} className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)]"><RotateCcw className="h-3 w-3" />Вернуть</button>
              : <button type="button" onClick={() => void onResolve(c.id, true)} className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-emerald-700 hover:bg-emerald-50"><Check className="h-3.5 w-3.5" />Решено</button>)}
            {(mine || canModerate) && <button type="button" onClick={() => void onDelete(c.id)} aria-label="Удалить" className="ml-auto rounded-lg px-2 py-1 text-xs text-rose-600 hover:bg-rose-50"><Trash2 className="h-3.5 w-3.5" /></button>}
          </div>
        </div>
      )}
    </div>
  );
}
