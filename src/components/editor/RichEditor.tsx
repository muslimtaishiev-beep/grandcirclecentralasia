import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import type { Editor, JSONContent } from "@tiptap/core";
import { Check, MessageSquare, PenLine, ThumbsUp } from "lucide-react";
import { COMMENT_TYPES, type CommentAnchor, type CommentType } from "../../shared/docComments";
import { editorExtensions } from "./extensions";
import { commentsKey, type MarkedComment } from "./commentsExt";
import { anchorFromRange } from "./anchors";
import EditorToolbar from "./EditorToolbar";
import "./editor.css";

type TextAnchor = Extract<CommentAnchor, { kind: "text" }>;

export interface RichEditorProps {
  /** Содержимое при открытии (JSON редактора или HTML). Сменить — сменить key. */
  initial: JSONContent | string;
  editable: boolean;
  onChange?: (json: JSONContent) => void;
  comments: MarkedComment[];
  active: string | null;
  onActivate: (id: string | null) => void;
  /** Можно ли оставить комментарий к выделенному. */
  onComment?: (anchor: TextAnchor, type: CommentType, text: string) => Promise<boolean>;
  onReady?: (editor: Editor) => void;
  onLost?: (ids: Set<string>) => void;
  toolbarExtra?: ReactNode;
  placeholder?: string;
}

/**
 * Документ как лист бумаги. В просмотре — читается и комментируется,
 * в правке — сверху панель инструментов. Один на все документы.
 */
export default function RichEditor(p: RichEditorProps) {
  const activate = useRef(p.onActivate); activate.current = p.onActivate;
  const changed = useRef(p.onChange); changed.current = p.onChange;
  const editor = useEditor({
    extensions: editorExtensions({ placeholder: p.placeholder, comments: { onActivate: id => activate.current(id) } }),
    content: p.initial,
    editable: p.editable,
    shouldRerenderOnTransaction: true,
    immediatelyRender: true,
    onUpdate: ({ editor: e }) => changed.current?.(e.getJSON()),
  }, []);

  useEffect(() => { if (editor) p.onReady?.(editor); }, [editor]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (editor && editor.isEditable !== p.editable) editor.setEditable(p.editable, false); }, [editor, p.editable]);

  // Подсветка комментариев: список и выбранный.
  const onLost = useRef(p.onLost); onLost.current = p.onLost;
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.view.dispatch(editor.state.tr.setMeta(commentsKey, { list: p.comments, active: p.active }).setMeta("addToHistory", false));
    onLost.current?.(commentsKey.getState(editor.state)?.lost || new Set());
  }, [editor, p.comments, p.active]);

  // Выбрали комментарий в панели — прокрутить к нему.
  useEffect(() => {
    if (!editor || !p.active) return;
    const el = editor.view.dom.querySelector(`[data-comment="${CSS.escape(p.active)}"]`);
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [editor, p.active]);

  // Выделение → кнопки комментария над ним.
  const wrap = useRef<HTMLDivElement>(null);
  const [bubble, setBubble] = useState<null | { x: number; y: number; anchor: TextAnchor }>(null);
  const [mode, setMode] = useState<CommentType | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const pop = useRef<HTMLDivElement>(null);
  // Текущий режим — через ref: отложенная проверка выделения не должна видеть старый.
  const modeRef = useRef(mode); modeRef.current = mode;
  const can = !!p.onComment;
  const readSelection = useCallback(() => {
    if (!editor || !can || modeRef.current) return;
    const s = window.getSelection();
    const host = wrap.current;
    if (!s || s.isCollapsed || !s.rangeCount || !host || !editor.view.dom.contains(s.anchorNode) || !editor.view.dom.contains(s.focusNode)) { setBubble(null); return; }
    try {
      const a = editor.view.posAtDOM(s.anchorNode!, s.anchorOffset); const b = editor.view.posAtDOM(s.focusNode!, s.focusOffset);
      const anchor = anchorFromRange(editor.state.doc, Math.min(a, b), Math.max(a, b));
      if (!anchor) { setBubble(null); return; }
      const r = s.getRangeAt(0).getBoundingClientRect(); const h = host.getBoundingClientRect();
      setBubble({ x: Math.max(8, Math.min(h.width - 300, r.left - h.left + r.width / 2 - 150)), y: r.top - h.top - 48, anchor });
    } catch { setBubble(null); }
  }, [editor, can]);
  useEffect(() => {
    // Клики внутри окна комментария выделение не трогают.
    const up = (e: Event) => { if (pop.current?.contains(e.target as Node)) return; setTimeout(readSelection, 0); };
    document.addEventListener("mouseup", up); document.addEventListener("keyup", up); document.addEventListener("touchend", up);
    return () => { document.removeEventListener("mouseup", up); document.removeEventListener("keyup", up); document.removeEventListener("touchend", up); };
  }, [readSelection]);

  const close = () => { setBubble(null); setMode(null); setText(""); };
  const send = async (type: CommentType, body: string) => {
    if (!bubble || !p.onComment) return;
    setBusy(true);
    try { if (await p.onComment(bubble.anchor, type, body)) { close(); window.getSelection()?.removeAllRanges(); } }
    finally { setBusy(false); }
  };

  if (!editor) return null;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {p.editable && (
        <div className="sticky top-0 z-20 border-b border-[var(--border-color)] bg-[var(--bg-surface)]">
          <EditorToolbar editor={editor} extra={p.toolbarExtra} />
        </div>
      )}
      <div ref={wrap} className="relative px-0 py-4 sm:px-4 sm:py-6">
        <div className="dk-page"><EditorContent editor={editor} /></div>
        {bubble && (
          <div ref={pop} className="absolute z-30 w-[300px] rounded-xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-1.5 shadow-xl" style={{ left: bubble.x, top: Math.max(0, bubble.y) }} onMouseDown={e => { if ((e.target as HTMLElement).tagName !== "TEXTAREA") e.preventDefault(); }}>
            {!mode ? (
              <div className="flex gap-1">
                <BubbleBtn type="fix" onClick={() => setMode("fix")} icon={<PenLine className="h-4 w-4" />} />
                <BubbleBtn type="great" onClick={() => void send("great", "")} icon={<ThumbsUp className="h-4 w-4" />} disabled={busy} />
                <BubbleBtn type="note" onClick={() => setMode("note")} icon={<MessageSquare className="h-4 w-4" />} />
              </div>
            ) : (
              <form className="space-y-1.5 p-1" onSubmit={e => { e.preventDefault(); void send(mode, text); }}>
                <div className="text-xs font-semibold" style={{ color: COMMENT_TYPES[mode].tone }}>{COMMENT_TYPES[mode].label}</div>
                <textarea autoFocus rows={3} value={text} onChange={e => setText(e.target.value)} placeholder={mode === "fix" ? "Что исправить (можно оставить пустым)" : "Ваш комментарий"}
                  onKeyDown={e => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void send(mode, text); } if (e.key === "Escape") close(); }}
                  className="w-full resize-none rounded-lg border border-[var(--border-color)] bg-transparent px-2 py-1.5 text-sm text-[var(--text-main)] outline-none focus:border-[var(--accent)]" />
                <div className="flex justify-end gap-1.5">
                  <button type="button" onClick={close} className="rounded-lg px-2.5 py-1 text-sm text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)]">Отмена</button>
                  <button type="submit" disabled={busy || (mode === "note" && !text.trim())} className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 py-1 text-sm font-medium text-white disabled:opacity-50"><Check className="h-3.5 w-3.5" />Отправить</button>
                </div>
              </form>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function BubbleBtn({ type, onClick, icon, disabled }: { type: CommentType; onClick: () => void; icon: ReactNode; disabled?: boolean }) {
  const t = COMMENT_TYPES[type];
  return (
    <button type="button" disabled={disabled} onClick={onClick}
      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-sm font-medium transition hover:brightness-95 disabled:opacity-50"
      style={{ background: t.mark, color: t.tone }}>
      {icon}{t.label}
    </button>
  );
}
