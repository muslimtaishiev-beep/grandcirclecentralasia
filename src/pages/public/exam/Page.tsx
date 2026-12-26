import React, { useRef } from "react";
import PublicBrand from "../../../components/public/PublicBrand";
import LegalLinks from "../../../components/public/LegalLinks";
import { lookAttrs, type Look } from "./look";

/** Страница вне теста: вход, вводные экраны, итог. */
export function Page({ look, org, wide, legal = true, children }: { look: Look; org?: { id?: string; name: string; logoUrl: string | null } | null; wide?: boolean; legal?: boolean; children: React.ReactNode }) {
  return (
    <div className="ex px-4 py-8 sm:py-12" {...lookAttrs(look)}>
      <div className={`mx-auto w-full ${wide ? "max-w-3xl" : "max-w-xl"}`}>
        {org && <PublicBrand name={org.name} logoUrl={org.logoUrl} dark={look.colors === "dark" || look.colors === "yellow"} />}
        {children}
        {legal && <LegalLinks orgId={org?.id} />}
      </div>
    </div>
  );
}
export function Field({ l, children }: { l: string; children: React.ReactNode }) {
  return <label className="block"><span className="block text-sm mb-1.5">{l}</span>{children}</label>;
}
/** Номер работы. Удержать 3 секунды — ввод кода проктора (на планшете нет клавиатуры). */
export function HoldNumber({ value, onHold, className = "" }: { value: string; onHold: () => void; className?: string }) {
  const t = useRef<ReturnType<typeof setTimeout> | null>(null);
  const off = () => { if (t.current) clearTimeout(t.current); t.current = null; };
  return <span className={`ex-num select-none touch-none ${className}`} onPointerDown={() => { off(); t.current = setTimeout(onHold, 3000); }} onPointerUp={off} onPointerLeave={off} onPointerCancel={off}>{value}</span>;
}
