import { useRef, useState, type ReactNode } from "react";
import type { Editor } from "@tiptap/core";
import {
  AlignCenter, AlignJustify, AlignLeft, AlignRight, Bold, Eraser, Highlighter, ImagePlus, Italic, Link2, List, ListChecks, ListOrdered,
  Minus, Palette, Redo2, Strikethrough, Table2, Underline, Undo2,
} from "lucide-react";
import { shrinkImage } from "./docxIO";

/**
 * Панель правки: то, что нужно в школьных документах, без лишнего.
 * Одна для всех документов; своё (печать, подпись, шаблоны) — в extra.
 */
const FONTS = ["Times New Roman", "Arial", "Calibri", "Georgia", "Verdana", "Courier New"];
const SIZES = [9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 36];
const COLORS = ["#111827", "#6b7280", "#dc2626", "#ea580c", "#ca8a04", "#16a34a", "#0891b2", "#2563eb", "#7c3aed", "#db2777"];
const MARKS = ["#fef08a", "#bbf7d0", "#bae6fd", "#fbcfe8", "#fed7aa", "#e9d5ff"];

function Btn({ on, title, onClick, children, disabled }: { on?: boolean; title: string; onClick: () => void; children: ReactNode; disabled?: boolean }) {
  return (
    <button type="button" title={title} aria-label={title} disabled={disabled} onMouseDown={e => e.preventDefault()} onClick={onClick}
      className={`inline-flex h-8 min-w-8 shrink-0 items-center justify-center rounded-md px-1.5 text-sm transition disabled:opacity-40 ${on ? "bg-[var(--accent)]/15 text-[var(--accent)]" : "text-[var(--text-main)] hover:bg-[var(--bg-surface-hover)]"}`}>
      {children}
    </button>
  );
}
const Sep = () => <span className="mx-1 h-5 w-px shrink-0 bg-[var(--border-color)]" />;
const sel = "h-8 shrink-0 rounded-md border border-[var(--border-color)] bg-[var(--bg-surface)] px-1.5 text-sm text-[var(--text-main)]";

function Swatches({ colors, onPick, onClear, clearLabel }: { colors: string[]; onPick: (c: string) => void; onClear: () => void; clearLabel: string }) {
  return (
    <div className="absolute left-0 top-9 z-30 w-48 rounded-xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-2 shadow-lg">
      <div className="grid grid-cols-5 gap-1.5">
        {colors.map(c => <button key={c} type="button" onMouseDown={e => e.preventDefault()} onClick={() => onPick(c)} className="h-7 w-7 rounded-md border border-black/10" style={{ background: c }} aria-label={c} />)}
      </div>
      <button type="button" onMouseDown={e => e.preventDefault()} onClick={onClear} className="mt-2 w-full rounded-md px-2 py-1 text-left text-xs text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)]">{clearLabel}</button>
    </div>
  );
}

export default function EditorToolbar({ editor, extra }: { editor: Editor; extra?: ReactNode }) {
  const [menu, setMenu] = useState<null | "color" | "mark" | "table" | "link">(null);
  const [href, setHref] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const c = () => editor.chain().focus();
  const toggle = (m: typeof menu) => setMenu(v => (v === m ? null : m));
  const style = editor.isActive("heading", { level: 1 }) ? "h1" : editor.isActive("heading", { level: 2 }) ? "h2" : editor.isActive("heading", { level: 3 }) ? "h3" : "p";
  const ts = editor.getAttributes("textStyle");
  const font = String(ts.fontFamily || "").split(",")[0].replace(/["']/g, "");
  const size = String(ts.fontSize || "").replace("pt", "");
  const inTable = editor.isActive("table");

  const addImage = async (f: File) => {
    const src = await new Promise<string>(ok => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.readAsDataURL(f); });
    c().setImage({ src: await shrinkImage(src, f.type) }).run();
  };

  return (
    <div className="relative flex items-center gap-0.5 overflow-x-auto px-2 py-1.5 [scrollbar-width:thin]" onMouseLeave={() => menu !== "link" && setMenu(null)}>
      <Btn title="Отменить (⌘Z)" onClick={() => c().undo().run()} disabled={!editor.can().undo()}><Undo2 className="h-4 w-4" /></Btn>
      <Btn title="Повторить (⌘⇧Z)" onClick={() => c().redo().run()} disabled={!editor.can().redo()}><Redo2 className="h-4 w-4" /></Btn>
      <Sep />
      <select className={sel} value={style} aria-label="Стиль" onChange={e => {
        const v = e.target.value;
        if (v === "p") c().setParagraph().run(); else c().setHeading({ level: Number(v.slice(1)) as 1 | 2 | 3 }).run();
      }}>
        <option value="p">Обычный</option><option value="h1">Заголовок 1</option><option value="h2">Заголовок 2</option><option value="h3">Заголовок 3</option>
      </select>
      <select className={`${sel} w-32`} value={FONTS.includes(font) ? font : ""} aria-label="Шрифт" onChange={e => (e.target.value ? c().setFontFamily(e.target.value).run() : c().unsetFontFamily().run())}>
        <option value="">Шрифт</option>{FONTS.map(f => <option key={f} value={f}>{f}</option>)}
      </select>
      <select className={`${sel} w-16`} value={SIZES.includes(Number(size)) ? size : ""} aria-label="Размер" onChange={e => (e.target.value ? c().setFontSize(`${e.target.value}pt`).run() : c().unsetFontSize().run())}>
        <option value="">12</option>{SIZES.map(s => <option key={s} value={s}>{s}</option>)}
      </select>
      <Sep />
      <Btn title="Жирный (⌘B)" on={editor.isActive("bold")} onClick={() => c().toggleBold().run()}><Bold className="h-4 w-4" /></Btn>
      <Btn title="Курсив (⌘I)" on={editor.isActive("italic")} onClick={() => c().toggleItalic().run()}><Italic className="h-4 w-4" /></Btn>
      <Btn title="Подчёркнутый (⌘U)" on={editor.isActive("underline")} onClick={() => c().toggleUnderline().run()}><Underline className="h-4 w-4" /></Btn>
      <Btn title="Зачёркнутый" on={editor.isActive("strike")} onClick={() => c().toggleStrike().run()}><Strikethrough className="h-4 w-4" /></Btn>
      <span className="relative">
        <Btn title="Цвет текста" onClick={() => toggle("color")}><Palette className="h-4 w-4" style={{ color: ts.color || undefined }} /></Btn>
        {menu === "color" && <Swatches colors={COLORS} onPick={v => { c().setColor(v).run(); setMenu(null); }} onClear={() => { c().unsetColor().run(); setMenu(null); }} clearLabel="Обычный цвет" />}
      </span>
      <span className="relative">
        <Btn title="Выделить цветом" on={editor.isActive("highlight")} onClick={() => toggle("mark")}><Highlighter className="h-4 w-4" /></Btn>
        {menu === "mark" && <Swatches colors={MARKS} onPick={v => { c().setHighlight({ color: v }).run(); setMenu(null); }} onClear={() => { c().unsetHighlight().run(); setMenu(null); }} clearLabel="Без выделения" />}
      </span>
      <Sep />
      <Btn title="По левому краю" on={editor.isActive({ textAlign: "left" })} onClick={() => c().setTextAlign("left").run()}><AlignLeft className="h-4 w-4" /></Btn>
      <Btn title="По центру" on={editor.isActive({ textAlign: "center" })} onClick={() => c().setTextAlign("center").run()}><AlignCenter className="h-4 w-4" /></Btn>
      <Btn title="По правому краю" on={editor.isActive({ textAlign: "right" })} onClick={() => c().setTextAlign("right").run()}><AlignRight className="h-4 w-4" /></Btn>
      <Btn title="По ширине" on={editor.isActive({ textAlign: "justify" })} onClick={() => c().setTextAlign("justify").run()}><AlignJustify className="h-4 w-4" /></Btn>
      <Sep />
      <Btn title="Маркированный список" on={editor.isActive("bulletList")} onClick={() => c().toggleBulletList().run()}><List className="h-4 w-4" /></Btn>
      <Btn title="Нумерованный список" on={editor.isActive("orderedList")} onClick={() => c().toggleOrderedList().run()}><ListOrdered className="h-4 w-4" /></Btn>
      <Btn title="Список задач" on={editor.isActive("taskList")} onClick={() => c().toggleTaskList().run()}><ListChecks className="h-4 w-4" /></Btn>
      <Sep />
      <span className="relative">
        <Btn title="Таблица" on={inTable} onClick={() => (inTable ? toggle("table") : c().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run())}><Table2 className="h-4 w-4" /></Btn>
        {menu === "table" && inTable && (
          <div className="absolute left-0 top-9 z-30 w-56 rounded-xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-1 text-sm shadow-lg">
            {([
              ["Строка выше", () => c().addRowBefore().run()], ["Строка ниже", () => c().addRowAfter().run()],
              ["Столбец слева", () => c().addColumnBefore().run()], ["Столбец справа", () => c().addColumnAfter().run()],
              ["Объединить ячейки", () => c().mergeCells().run()], ["Разделить ячейку", () => c().splitCell().run()],
              ["Строка-заголовок", () => c().toggleHeaderRow().run()],
              ["Удалить строку", () => c().deleteRow().run()], ["Удалить столбец", () => c().deleteColumn().run()],
              ["Удалить таблицу", () => c().deleteTable().run()],
            ] as [string, () => void][]).map(([l, f]) => (
              <button key={l} type="button" onMouseDown={e => e.preventDefault()} onClick={() => { f(); setMenu(null); }}
                className={`block w-full rounded-md px-2 py-1.5 text-left hover:bg-[var(--bg-surface-hover)] ${l.startsWith("Удалить") ? "text-rose-600" : "text-[var(--text-main)]"}`}>{l}</button>
            ))}
          </div>
        )}
      </span>
      <Btn title="Картинка" onClick={() => file.current?.click()}><ImagePlus className="h-4 w-4" /></Btn>
      <span className="relative">
        <Btn title="Ссылка" on={editor.isActive("link")} onClick={() => { setHref(String(editor.getAttributes("link").href || "")); toggle("link"); }}><Link2 className="h-4 w-4" /></Btn>
        {menu === "link" && (
          <form className="absolute left-0 top-9 z-30 flex w-72 gap-1 rounded-xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-2 shadow-lg"
            onSubmit={e => { e.preventDefault(); const v = href.trim(); if (v) c().extendMarkRange("link").setLink({ href: /^(https?:|mailto:)/i.test(v) ? v : `https://${v}` }).run(); else c().unsetLink().run(); setMenu(null); }}>
            <input autoFocus value={href} onChange={e => setHref(e.target.value)} placeholder="https://…" className="min-w-0 flex-1 rounded-md border border-[var(--border-color)] bg-transparent px-2 py-1 text-sm text-[var(--text-main)]" />
            <button type="submit" className="rounded-md bg-[var(--accent)] px-2 text-sm text-white">OK</button>
          </form>
        )}
      </span>
      <Btn title="Линия" onClick={() => c().setHorizontalRule().run()}><Minus className="h-4 w-4" /></Btn>
      <Btn title="Очистить оформление" onClick={() => c().unsetAllMarks().clearNodes().run()}><Eraser className="h-4 w-4" /></Btn>
      {extra && <><Sep />{extra}</>}
      <input ref={file} type="file" accept="image/*" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) void addImage(f); e.target.value = ""; }} />
    </div>
  );
}
