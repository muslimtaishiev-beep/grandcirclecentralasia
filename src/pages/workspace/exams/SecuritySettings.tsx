import React, { useEffect, useState } from "react";
import { SECURITY_PRESETS, type ExamSecurity } from "../../../shared/examSecurity";
import { input, label } from "../journals/components/ui";

/** Ограничения на время теста: готовый уровень, подробности — по нажатию. */
export default function SecuritySettings({ value: v, onChange }: { value: ExamSecurity; onChange: (v: ExamSecurity) => void }) {
  const [open, setOpen] = useState(v.preset === "custom");
  const [apps, setApps] = useState(v.allowApps.join(", "));
  useEffect(() => { setApps(v.allowApps.join(", ")); }, [v.allowApps.join("|")]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Правка одного ограничения — уровень «Свой», пока набор снова не совпадёт с готовым. */
  const upd = (p: Partial<ExamSecurity>) => {
    const n = { ...v, ...p };
    const core = ({ preset: _p, allowApps: _a, link: _l, ...x }: ExamSecurity) => x;
    const same = SECURITY_PRESETS.find(q => Object.entries(core(q.value)).every(([k, val]) => (n as unknown as Record<string, unknown>)[k] === val));
    onChange({ ...n, preset: same?.id || "custom" });
  };
  const link = (p: Partial<ExamSecurity["link"]>) => onChange({ ...v, link: { ...v.link, ...p } });
  const check = (k: "fullscreen" | "clipboard" | "closeApps" | "capture" | "singleDisplay" | "remote", l: string) => (
    <label key={k} className="flex items-start gap-2 text-sm text-[var(--text-main)]"><input type="checkbox" className="mt-1" checked={v[k]} onChange={e => upd({ [k]: e.target.checked })} /><span>{l}</span></label>
  );
  const num = (k: "maxDrops" | "maxMinutes" | "waitMinutes", l: string, min: number, max: number) => (
    <label className="flex items-center gap-2 text-sm text-[var(--text-main)]"><span className="flex-1">{l}</span><input type="number" min={min} max={max} className={`${input} !w-20`} value={v.link[k]} onChange={e => link({ [k]: Math.min(max, Math.max(0, Math.round(Number(e.target.value) || 0))) })} /></label>
  );
  const seg = (on: boolean) => `px-3 py-1.5 text-sm font-medium border-r last:border-r-0 border-[var(--border-color)] ${on ? "bg-[var(--accent)] text-white" : "text-[var(--text-main)] hover:bg-[var(--bg-surface-hover)]"}`;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-x-8 gap-y-3">
        <div>
          <span className={label}>Уровень</span>
          <div className="inline-flex rounded-md border border-[var(--border-color)] overflow-hidden" role="group">
            {SECURITY_PRESETS.map(p => <button key={p.id} type="button" aria-pressed={v.preset === p.id} className={seg(v.preset === p.id)} onClick={() => onChange({ ...p.value, allowApps: v.allowApps, link: v.link })}>{p.label}</button>)}
            <button type="button" aria-pressed={v.preset === "custom"} className={seg(v.preset === "custom")} onClick={() => { setOpen(true); onChange({ ...v, preset: "custom" }); }}>Свой</button>
          </div>
        </div>
        <div>
          <span className={label}>Где сдавать</span>
          <div className="inline-flex rounded-md border border-[var(--border-color)] overflow-hidden" role="group">
            <button type="button" aria-pressed={v.where === "any"} className={seg(v.where === "any")} onClick={() => upd({ where: "any" })}>Где угодно</button>
            <button type="button" aria-pressed={v.where === "app"} className={seg(v.where === "app")} onClick={() => upd({ where: "app" })}>Только в приложении</button>
          </div>
        </div>
      </div>
      <button type="button" className="text-sm text-[var(--accent)] font-semibold hover:underline" aria-expanded={open} onClick={() => setOpen(o => !o)}>{open ? "Скрыть подробности" : "Подробности"}</button>
      {open && (
        <div className="grid lg:grid-cols-3 gap-6 border-t border-[var(--border-color)] pt-4">
          <div className="space-y-2">
            <h4 className="text-sm font-semibold text-[var(--text-main)]">Везде</h4>
            {check("fullscreen", "Полный экран")}
            {check("clipboard", "Запрет копирования, вставки и печати")}
          </div>
          <div className="space-y-2">
            <h4 className="text-sm font-semibold text-[var(--text-main)]">В приложении</h4>
            {check("closeApps", "Закрывать посторонние программы")}
            {v.closeApps && <input className={input} aria-label="Не закрывать программы" placeholder="Не закрывать: Калькулятор, NVDA" value={apps} onChange={e => setApps(e.target.value)} onBlur={() => onChange({ ...v, allowApps: apps.split(/[,;\n]/).map(x => x.trim()).filter(x => x.length >= 2) })} />}
            {check("capture", "Скрывать тест на снимках экрана")}
            {check("singleDisplay", "Только один монитор")}
            {check("remote", "Искать удалённый доступ и виртуальную машину")}
          </div>
          <div className="space-y-2">
            <h4 className="text-sm font-semibold text-[var(--text-main)]">Обрыв связи</h4>
            <label className="flex items-start gap-2 text-sm text-[var(--text-main)]"><input type="checkbox" className="mt-1" checked={v.link.pause} onChange={e => link({ pause: e.target.checked })} /><span>Останавливать таймер</span></label>
            {v.link.pause && <>
              {num("maxDrops", "Обрывов без разрешения проктора", 0, 50)}
              {num("maxMinutes", "Минут без связи в сумме", 0, 240)}
              {num("waitMinutes", "Сдать работу, если нет связи, мин", 5, 1440)}
            </>}
          </div>
        </div>
      )}
    </div>
  );
}
