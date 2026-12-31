import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import { Building, Check, ChevronDown, ChevronRight, LogOut } from "lucide-react";
import { normalizeTenantStatus } from "../../shared/permissions";

/** Выбор организации: экран после входа и переключатель в шапке кабинета. */
export interface OrgOption {
  id: string;
  name?: string;
  role?: string;
  status?: string;
  customRole?: { name?: string } | null;
  branding?: { logoUrl?: string | null } | null;
  legal?: { logoUrl?: string; markUrl?: string } | null;
}

const ROLE: Record<string, string> = { owner: "Владелец", "org:owner": "Владелец", admin: "Администратор", "org:admin": "Администратор", superadmin: "Суперадминистратор" };
const nameOf = (t?: OrgOption | null) => (t?.name && !t.name.startsWith("org_") ? t.name : "Воркспейс");
const roleOf = (t: OrgOption) => (normalizeTenantStatus(t.status) === "suspended" ? "Приостановлена" : t.customRole?.name || ROLE[String(t.role)] || "Сотрудник");
const byName = (a: OrgOption, b: OrgOption) => nameOf(a).localeCompare(nameOf(b), "ru");

function Mark({ t, big }: { t: OrgOption | null; big?: boolean }) {
  const [broken, setBroken] = useState(false);
  const src = t?.legal?.markUrl || t?.branding?.logoUrl || t?.legal?.logoUrl;
  const box = big ? "w-14 h-14 rounded-xl" : "w-8 h-8 rounded";
  if (src && !broken) return <img src={src} alt="" onError={() => setBroken(true)} className={`${box} shrink-0 object-contain bg-white border border-[var(--border-color)] p-0.5`} />;
  return <span className={`${box} shrink-0 bg-[var(--accent)] text-white flex items-center justify-center`}><Building className={big ? "w-6 h-6" : "w-4 h-4"} /></span>;
}

export function OrgChooser({ tenants, onLogout }: { tenants: OrgOption[]; onLogout: () => void }) {
  return (
    <div className="min-h-dvh bg-[var(--bg-app)] flex items-center justify-center p-4">
      <main className="w-full max-w-lg">
        <h1 className="text-2xl font-bold text-[var(--text-main)] mb-5">Куда войти?</h1>
        <ul className="space-y-3">
          {[...tenants].sort(byName).map(t => (
            <li key={t.id}>
              <Link to={`/workspace/${t.id}`} className="flex items-center gap-4 p-4 rounded-2xl border border-[var(--border-color)] bg-[var(--bg-surface)] shadow-sm hover:border-[var(--accent)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] transition">
                <Mark t={t} big />
                <span className="min-w-0 flex-1">
                  <span className="block font-semibold text-[var(--text-main)] break-words">{nameOf(t)}</span>
                  <span className="block text-sm text-[var(--text-muted)]">{roleOf(t)}</span>
                </span>
                <ChevronRight className="w-5 h-5 shrink-0 text-[var(--text-muted)]" />
              </Link>
            </li>
          ))}
        </ul>
        <button type="button" onClick={onLogout} className="mt-6 inline-flex items-center gap-2 text-sm text-[var(--text-muted)] hover:text-[var(--text-main)] cursor-pointer"><LogOut className="w-4 h-4" /> Выйти</button>
      </main>
    </div>
  );
}

export function OrgSwitcher({ tenants, active }: { tenants: OrgOption[]; active: OrgOption | null }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (!open) return;
    const out = (e: PointerEvent) => { if (![box, menu].some(r => r.current?.contains(e.target as Node))) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", out); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", out); document.removeEventListener("keydown", esc); };
  }, [open]);
  const title = <span className="font-bold text-[var(--text-main)] truncate text-sm sm:text-base">{nameOf(active)}</span>;
  if (tenants.length < 2) return <div className="flex items-center gap-2 min-w-0"><Mark t={active} />{title}</div>;
  return (
    <div ref={box} className="relative min-w-0">
      <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open} title="Сменить организацию"
        className="flex items-center gap-2 min-w-0 max-w-full rounded-lg pr-1.5 hover:bg-black/5 dark:hover:bg-white/10 transition cursor-pointer">
        <Mark key={active?.id} t={active} />{title}<ChevronDown className={`w-4 h-4 shrink-0 text-[var(--text-muted)] transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {/* Поверх страницы: внутри шапки список уходил бы под неё. */}
      {open && createPortal(
        <ul ref={menu} style={{ left: Math.min(box.current?.getBoundingClientRect().left ?? 16, window.innerWidth - 304), top: (box.current?.getBoundingClientRect().bottom ?? 48) + 8 }}
          className="fixed z-[60] w-72 max-w-[calc(100vw-2rem)] max-h-[70vh] overflow-y-auto rounded-xl border border-[var(--border-color)] bg-[var(--bg-surface)] shadow-xl p-1.5">
          {[...tenants].sort(byName).map(t => (
            <li key={t.id}>
              <Link to={`/workspace/${t.id}`} onClick={() => setOpen(false)} aria-current={t.id === active?.id ? "true" : undefined}
                className="flex items-center gap-3 px-2.5 py-2 rounded-lg hover:bg-[var(--bg-surface-hover)]">
                <Mark t={t} />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium text-[var(--text-main)] truncate">{nameOf(t)}</span>
                  <span className="block text-xs text-[var(--text-muted)] truncate">{roleOf(t)}</span>
                </span>
                {t.id === active?.id && <Check className="w-4 h-4 shrink-0 text-[var(--accent)]" />}
              </Link>
            </li>
          ))}
        </ul>, document.body)}
    </div>
  );
}
