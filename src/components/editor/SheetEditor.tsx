import { useEffect, useMemo, useRef, useState } from "react";
import { Workbook, type WorkbookInstance } from "@fortune-sheet/react";
import "@fortune-sheet/react/dist/index.css";
import { MessageSquare, PenLine, ThumbsUp } from "lucide-react";
import { COMMENT_TYPES, colName, type CommentAnchor, type CommentType, type DocComment } from "../../shared/docComments";
import { normalizeSheets, type FsSheet } from "./sheetIO";

type CellAnchor = Extract<CommentAnchor, { kind: "cell" }>;

/**
 * Таблица как в Google Sheets. В просмотре — только чтение и комментарии к
 * ячейке; в правке — панель инструментов и строка формул. Ячейки с
 * комментариями помечены цветным уголком.
 */
export default function SheetEditor({ initial, editable, onChange, comments, active, onActivate, onComment }: {
  initial: FsSheet[];
  editable: boolean;
  onChange?: (sheets: FsSheet[]) => void;
  comments: Pick<DocComment, "id" | "anchor" | "type" | "resolved">[];
  active: string | null;
  onActivate: (id: string | null) => void;
  onComment?: (anchor: CellAnchor, type: CommentType, text: string) => Promise<boolean>;
}) {
  const wb = useRef<WorkbookInstance>(null);
  const [cell, setCell] = useState<CellAnchor | null>(null);
  const [mode, setMode] = useState<CommentType | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const changed = useRef(onChange); changed.current = onChange;
  const lastSig = useRef("");
  // Последнее состояние таблицы: при переходе «просмотр ↔ правка» таблица
  // пересоздаётся (FortuneSheet не меняет режим на лету) — с этими данными.
  const latest = useRef<FsSheet[]>(normalizeSheets(initial));
  if (!lastSig.current) lastSig.current = JSON.stringify(latest.current);

  // Где комментарии: «лист|строка|столбец» → тип.
  const marks = useMemo(() => {
    const m = new Map<string, CommentType>();
    for (const c of comments) if (!c.resolved && c.anchor?.kind === "cell") m.set(`${c.anchor.sheet}|${c.anchor.r}|${c.anchor.c}`, c.type);
    return m;
  }, [comments]);
  const marksRef = useRef(marks); marksRef.current = marks;
  const sheetName = () => { try { return String(wb.current?.getSheet()?.name || ""); } catch { return ""; } };
  const sheetRef = useRef(sheetName);

  // Выбрали комментарий в панели — перейти к ячейке.
  useEffect(() => {
    const a = comments.find(x => x.id === active)?.anchor;
    if (!a || a.kind !== "cell" || !wb.current) return;
    try {
      const target = wb.current.getAllSheets().find(s => s.name === a.sheet);
      if (target?.id) wb.current.activateSheet({ id: target.id });
      wb.current.setSelection([{ row: [a.r, a.r], column: [a.c, a.c] }]);
    } catch { /* лист удалили */ }
  }, [active, comments]);

  const hooks = useMemo(() => ({
    afterSelectionChange: (_id: string, sel: { row: number[]; column: number[] }) => {
      const r = sel?.row?.[0], c = sel?.column?.[0];
      if (r === undefined || c === undefined) return;
      const sheet = sheetRef.current();
      setCell({ kind: "cell", sheet, r, c, label: `${colName(c)}${r + 1}` });
      setMode(null); setText("");
      const hit = comments.find(x => !x.resolved && x.anchor?.kind === "cell" && x.anchor.sheet === sheet && x.anchor.r === r && x.anchor.c === c);
      if (hit) onActivate(hit.id);
    },
    afterRenderCell: (_cell: unknown, info: { row: number; column: number; endX: number; startY: number }, ctx: CanvasRenderingContext2D) => {
      const t = marksRef.current.get(`${sheetRef.current()}|${info.row}|${info.column}`);
      if (!t) return;
      ctx.save(); ctx.fillStyle = COMMENT_TYPES[t].tone;
      ctx.beginPath(); ctx.moveTo(info.endX - 8, info.startY); ctx.lineTo(info.endX, info.startY); ctx.lineTo(info.endX, info.startY + 8); ctx.closePath(); ctx.fill();
      ctx.restore();
    },
  }), [comments, onActivate]);

  const send = async (type: CommentType, body: string) => {
    if (!cell || !onComment) return;
    setBusy(true);
    try { if (await onComment(cell, type, body)) { setMode(null); setText(""); } } finally { setBusy(false); }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {onComment && (
        <div className="flex min-h-[44px] flex-wrap items-center gap-1.5 border-b border-[var(--border-color)] bg-[var(--bg-surface)] px-3 py-1.5 text-sm">
          {!cell ? <span className="text-[var(--text-muted)]">Выберите ячейку, чтобы оставить комментарий</span> : !mode ? (
            <>
              <span className="mr-1 font-medium text-[var(--text-main)]">{cell.label}</span>
              {(["fix", "great", "note"] as CommentType[]).map(t => {
                const I = t === "fix" ? PenLine : t === "great" ? ThumbsUp : MessageSquare;
                return <button key={t} type="button" disabled={busy} onClick={() => (t === "great" ? void send("great", "") : setMode(t))} className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium disabled:opacity-50" style={{ background: COMMENT_TYPES[t].mark, color: COMMENT_TYPES[t].tone }}><I className="h-3.5 w-3.5" />{COMMENT_TYPES[t].label}</button>;
              })}
            </>
          ) : (
            <form className="flex min-w-0 flex-1 items-center gap-1.5" onSubmit={e => { e.preventDefault(); void send(mode, text); }}>
              <span className="shrink-0 text-xs font-semibold" style={{ color: COMMENT_TYPES[mode].tone }}>{cell.label} · {COMMENT_TYPES[mode].label}</span>
              <input autoFocus value={text} onChange={e => setText(e.target.value)} onKeyDown={e => e.key === "Escape" && setMode(null)} placeholder={mode === "fix" ? "Что исправить" : "Комментарий"}
                className="min-w-0 flex-1 rounded-lg border border-[var(--border-color)] bg-transparent px-2 py-1 text-sm text-[var(--text-main)] outline-none focus:border-[var(--accent)]" />
              <button type="button" onClick={() => setMode(null)} className="rounded-lg px-2 py-1 text-xs text-[var(--text-muted)]">Отмена</button>
              <button type="submit" disabled={busy || (mode === "note" && !text.trim())} className="rounded-lg bg-[var(--accent)] px-2.5 py-1 text-xs font-medium text-white disabled:opacity-50">Отправить</button>
            </form>
          )}
        </div>
      )}
      <div className="relative min-h-0 flex-1 bg-white"><div className="absolute inset-0">
        <Workbook key={editable ? "edit" : "view"} ref={wb} data={latest.current as any} lang="ru" allowEdit={editable} showToolbar={editable} showFormulaBar={editable}
          hooks={hooks as any}
          onChange={(data: any) => {
            const clean = normalizeSheets(data as FsSheet[]);
            // Отдаём наверх только настоящие изменения (не первую отрисовку и не выбор ячейки).
            const sig = JSON.stringify(clean);
            latest.current = clean;
            if (sig === lastSig.current) return;
            lastSig.current = sig;
            changed.current?.(clean);
          }} />
      </div></div>
    </div>
  );
}
