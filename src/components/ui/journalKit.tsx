import React, { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, X, Search, Check } from "lucide-react";
import type { SelectOption } from "../../shared/journals";

/** Общие классы журналов — в тон остальному кабинету. */
export const card = "bg-[var(--bg-surface)] border border-[var(--border-color)] rounded-2xl shadow-sm";
export const input = "w-full bg-[var(--bg-app)] border border-[var(--border-color)] rounded-lg px-3 py-2 text-sm text-[var(--text-main)] outline-none focus:border-[var(--accent)] transition";
export const label = "block text-[11px] uppercase font-mono font-bold text-[var(--text-muted)] mb-1";
export const btn = "inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium border border-[var(--border-color)] text-[var(--text-main)] hover:bg-[var(--bg-surface-hover)] transition disabled:opacity-50 cursor-pointer";
export const btnPrimary = "inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-semibold bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white transition disabled:opacity-50 cursor-pointer";

/** Открытые окна по порядку: Esc закрывает только верхнее, а не всю стопку. */
const openModals: symbol[] = [];

/** Esc для любого окна поверх страницы: срабатывает только у верхнего. */
export function useEscape(onClose: () => void) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const me = Symbol("modal");
    openModals.push(me);
    const k = (e: KeyboardEvent) => { if (e.key === "Escape" && openModals[openModals.length - 1] === me) close.current(); };
    window.addEventListener("keydown", k);
    return () => { window.removeEventListener("keydown", k); openModals.splice(openModals.indexOf(me), 1); };
  }, []);
}

export function Modal({ title, onClose, children, wide, xwide }: { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean; xwide?: boolean }) {
  useEscape(onClose);
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 sm:p-3 overflow-y-auto" onMouseDown={onClose}>
      {/* Телефон — на весь экран: окно с отступами по краям там лишь отнимает место.
          По вертикали — my-auto, а не items-center: высокое окно с items-center
          срезалось сверху, и до шапки с кнопками было не долистать. */}
      <div className={`${card} w-full min-h-dvh sm:min-h-0 rounded-none sm:rounded-2xl ${xwide ? "max-w-6xl" : wide ? "max-w-3xl" : "max-w-lg"} sm:my-auto`} onMouseDown={e => e.stopPropagation()}>
        <div className="sticky top-0 z-10 bg-[var(--bg-surface)] flex items-center justify-between px-4 sm:px-5 py-3 sm:py-4 border-b border-[var(--border-color)] sm:rounded-t-2xl">
          <div className="flex items-center gap-1 min-w-0">
            <button onClick={onClose} className="p-2 -ml-2 rounded hover:bg-[var(--bg-surface-hover)] text-[var(--text-muted)] shrink-0" title="Назад" aria-label="Назад"><ArrowLeft className="w-4 h-4" /></button>
            <h3 className="font-bold text-[var(--text-main)] truncate">{title}</h3>
          </div>
          <button onClick={onClose} className="p-2 -mr-1 rounded hover:bg-[var(--bg-surface-hover)] text-[var(--text-muted)]" title="Закрыть"><X className="w-4 h-4" /></button>
        </div>
        <div className="p-4 sm:p-5">{children}</div>
      </div>
    </div>
  );
}

/**
 * Выбор из списка с поиском: учеников бывает несколько сотен, и обычный
 * <select> на телефоне превращается в бесконечную прокрутку. Ищет по
 * началу любого слова и по группе («7А» покажет весь класс).
 */
export function OptionPicker({
  options, value, onChange, multiple, values, onChangeMany, placeholder = "Начните вводить…", disabled,
}: {
  options: SelectOption[];
  value?: string | null;
  onChange?: (v: string | null) => void;
  multiple?: boolean;
  values?: string[];
  onChangeMany?: (v: string[]) => void;
  placeholder?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: PointerEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", h);
    return () => document.removeEventListener("pointerdown", h);
  }, [open]);

  /**
   * Закрыть список и снять фокус с поля. Без blur на iPhone поле остаётся
   * в фокусе (Safari не переводит его на нажатую кнопку), клавиатура
   * висит, а повторное нажатие на поле уже не открывает список.
   */
  const close = () => { setOpen(false); setQ(""); field.current?.blur(); };

  const chosen = new Set(multiple ? values || [] : value ? [value] : []);
  const hits = useMemo(() => {
    const s = q.trim().toLowerCase().replace(/ё/g, "е");
    const list = !s ? options : options.filter(o => {
      const hay = `${o.label} ${o.group || ""}`.toLowerCase().replace(/ё/g, "е");
      return hay.split(/\s+/).some(w => w.startsWith(s)) || hay.includes(s);
    });
    return list.slice(0, 80);
  }, [options, q]);

  // После выбора список закрывается и в режиме «несколько»: открытый, он
  // закрывал собой остальную форму. Ещё одного — снова нажать на поле.
  const pick = (label: string) => {
    if (multiple) {
      const next = chosen.has(label) ? [...chosen].filter(x => x !== label) : [...chosen, label];
      onChangeMany?.(next);
    } else {
      onChange?.(label);
    }
    close();
  };

  // Группа целиком — для «опоздал весь 7А».
  const groupHit = multiple && q.trim() ? options.filter(o => (o.group || "").toLowerCase() === q.trim().toLowerCase()) : [];

  return (
    <div ref={box} className="relative">
      {multiple && chosen.size > 0 && (
        <div className="flex flex-wrap gap-1 mb-1.5">
          {[...chosen].map(c => (
            <span key={c} className="inline-flex items-center gap-1 text-xs bg-[var(--accent)]/10 text-[var(--accent)] rounded-full pl-2 pr-1 py-0.5">
              {c}
              <button type="button" onClick={() => onChangeMany?.([...chosen].filter(x => x !== c))} className="hover:bg-[var(--accent)]/20 rounded-full p-0.5" aria-label={`Убрать ${c}`}><X className="w-3 h-3" /></button>
            </span>
          ))}
        </div>
      )}
      <div className="relative">
        <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
        <input
          className={`${input} pl-8 ${!multiple && value ? "font-medium" : ""}`}
          placeholder={!multiple && value ? value : placeholder}
          value={open ? q : (!multiple && value) || ""}
          ref={field}
          onFocus={() => { setOpen(true); setQ(""); }}
          onClick={() => setOpen(true)}
          onChange={e => { setQ(e.target.value); setOpen(true); }}
          onKeyDown={e => { if (e.key === "Escape" && open) { e.stopPropagation(); close(); } }}
          disabled={disabled}
        />
        {!multiple && value && !disabled && (
          <button type="button" onClick={() => onChange?.(null)} className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-[var(--text-muted)] hover:text-[var(--text-main)]" title="Очистить"><X className="w-3.5 h-3.5" /></button>
        )}
      </div>
      {open && !disabled && (
        <div className="absolute z-30 mt-1 w-full max-h-64 overflow-y-auto rounded-lg border border-[var(--border-color)] bg-[var(--bg-surface)] shadow-lg">
          {groupHit.length > 0 && (
            <button type="button" className="w-full text-left px-3 py-2 text-sm font-semibold text-[var(--accent)] hover:bg-[var(--bg-surface-hover)] border-b border-[var(--border-color)]"
              onClick={() => { onChangeMany?.([...new Set([...chosen, ...groupHit.map(o => o.label)])]); close(); }}>
              Добавить всю группу «{groupHit[0].group}» ({groupHit.length})
            </button>
          )}
          {hits.length === 0 && (
            <div className="px-3 py-3 text-sm text-[var(--text-muted)]">
              {options.length ? "Ничего не найдено" : "Список пуст — его заполняет ответственный в настройках журнала"}
            </div>
          )}
          {hits.map(o => (
            <button key={o.label} type="button" onClick={() => pick(o.label)}
              className="w-full flex items-center justify-between gap-2 text-left px-3 py-2 text-sm text-[var(--text-main)] hover:bg-[var(--bg-surface-hover)]">
              <span className="flex items-center gap-2 min-w-0">
                {chosen.has(o.label) ? <Check className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" /> : <span className="w-3.5 shrink-0" />}
                <span className="truncate">{o.label}</span>
              </span>
              {o.group && <span className="text-[11px] text-[var(--text-muted)] shrink-0">{o.group}</span>}
            </button>
          ))}
          {options.length > hits.length && hits.length === 80 && (
            <div className="px-3 py-2 text-[11px] text-[var(--text-muted)]">Показаны первые 80 — уточните поиск</div>
          )}
        </div>
      )}
    </div>
  );
}

/** Три состояния: да / нет / не отмечено. */
export function TriToggle({ value, yes, no, onChange, disabled, compact }: {
  value: boolean | null | undefined; yes: string; no: string; onChange: (v: boolean | null) => void; disabled?: boolean; compact?: boolean;
}) {
  const b = (active: boolean, tone: string) =>
    `${compact ? "px-2 py-1 text-xs" : "px-3 py-1.5 text-sm"} whitespace-nowrap rounded-md font-medium border transition disabled:opacity-50 ${active ? tone : "border-[var(--border-color)] text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)]"}`;
  return (
    <div className="inline-flex gap-1">
      <button type="button" disabled={disabled} onClick={() => onChange(value === true ? null : true)}
        className={b(value === true, "bg-emerald-500/15 border-emerald-500/40 text-emerald-600")}>{yes}</button>
      <button type="button" disabled={disabled} onClick={() => onChange(value === false ? null : false)}
        className={b(value === false, "bg-rose-500/15 border-rose-500/40 text-rose-600")}>{no}</button>
    </div>
  );
}
