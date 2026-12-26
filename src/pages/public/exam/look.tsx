import React, { useEffect, useState } from "react";
import { X } from "lucide-react";
import { readJson, writeJson } from "./api";
import "./exam.css";

/** Вид экрана: размер, шрифт, цвета. Выбор запоминается на устройстве. */
export interface Look { size: 1 | 2 | 3 | 4; font: "sans" | "serif"; colors: "light" | "dark" | "yellow" | "cream" }
const DEFAULT: Look = { size: 2, font: "sans", colors: "light" };
const KEY = "exam_look";
const clean = (v: Partial<Look> | null): Look => ({
  size: ([1, 2, 3, 4] as const).find(x => x === v?.size) || DEFAULT.size, font: v?.font === "serif" ? "serif" : "sans",
  colors: (["light", "dark", "yellow", "cream"] as const).find(x => x === v?.colors) || "light",
});
export function useLook(): [Look, (p: Partial<Look>) => void] {
  const [look, setLook] = useState<Look>(() => clean(readJson<Partial<Look> | null>(KEY, null)));
  useEffect(() => { writeJson(KEY, look); }, [look]);
  return [look, p => setLook(x => ({ ...x, ...p }))];
}
export const lookAttrs = (l: Look) => ({ "data-size": l.size, "data-font": l.font, "data-colors": l.colors });

const SIZES: { v: Look["size"]; l: string }[] = [{ v: 1, l: "Мелкий" }, { v: 2, l: "Обычный" }, { v: 3, l: "Крупный" }, { v: 4, l: "Очень крупный" }];
const FONTS: { v: Look["font"]; l: string }[] = [{ v: "sans", l: "Без засечек" }, { v: "serif", l: "С засечками" }];
const COLORS: { v: Look["colors"]; l: string; bg: string; fg: string }[] = [
  { v: "light", l: "Чёрный на белом", bg: "#fff", fg: "#1a1c20" }, { v: "dark", l: "Белый на чёрном", bg: "#0e0f11", fg: "#f1f2f4" },
  { v: "yellow", l: "Жёлтый на чёрном", bg: "#000", fg: "#ffe95c" }, { v: "cream", l: "Кремовый фон", bg: "#fbf4e2", fg: "#2a251b" },
];
function Row<T extends string | number>({ label, items, value, onPick, swatch }: { label: string; items: { v: T; l: string; bg?: string; fg?: string }[]; value: T; onPick: (v: T) => void; swatch?: boolean }) {
  return (
    <fieldset className="mt-5">
      <legend className="ex-muted text-sm mb-2">{label}</legend>
      <div className="grid gap-1.5">
        {items.map(i => (
          <button key={String(i.v)} type="button" className="ex-btn small !justify-start" aria-pressed={value === i.v} onClick={() => onPick(i.v)}>
            {swatch && <span aria-hidden className="w-6 h-6 grid place-items-center border text-sm" style={{ background: i.bg, color: i.fg, borderColor: "var(--ex-line)" }}>А</span>}{i.l}
          </button>
        ))}
      </div>
    </fieldset>
  );
}
export function LookPanel({ look, set, onClose }: { look: Look; set: (p: Partial<Look>) => void; onClose: () => void }) {
  useEffect(() => { const h = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); }; window.addEventListener("keydown", h); return () => window.removeEventListener("keydown", h); }, [onClose]);
  return (
    <aside className="ex-side" role="dialog" aria-label="Вид">
      <div className="flex items-center justify-between"><h2>Вид</h2><button className="ex-btn small !px-2" onClick={onClose} aria-label="Закрыть"><X className="w-4 h-4" /></button></div>
      <Row label="Размер текста" items={SIZES} value={look.size} onPick={size => set({ size })} />
      <Row label="Шрифт" items={FONTS} value={look.font} onPick={font => set({ font })} />
      <Row label="Цвета" items={COLORS} value={look.colors} onPick={colors => set({ colors })} swatch />
      <p className="ex-text mt-6 border-t pt-4" style={{ borderColor: "var(--ex-line)" }}>Пример текста вопроса</p>
    </aside>
  );
}
