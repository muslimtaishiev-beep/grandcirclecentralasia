import React, { Suspense, lazy, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { certificateHTML, openPrint, reportHTML, type PrintData } from "../../../lib/examPrint";
import type { Info } from "./api";
import type { Look } from "./look";
import { Field, Page } from "./Page";

const ResultExperience = lazy(() => import("../../../components/resultPage/ResultExperience"));

/** Итог работы и поиск результата по номеру и фамилии. */
const num = (n: number) => Number(n).toLocaleString("ru-RU", { maximumFractionDigits: 1 });

export function ResultCard({ r }: { r: any }) {
  return (
    <div className="text-left space-y-3 pt-2">
      <div className="flex flex-wrap gap-2 justify-center">
        {(r.parts || []).map((p: any) => <Pill key={p.title} t={p.title} v={p.value} />)}
        {!r.hideTotal && <Pill t="Результат" v={`${num(r.percent)}%`} />}
        {!r.hideTotal && <Pill t="Баллы" v={`${num(r.earned)} / ${num(r.max)}`} />}
        {r.mark != null && <Pill t="Отметка" v={String(r.mark)} />}
        {r.band != null && <Pill t="Балл 1–5" v={Number(r.band).toFixed(1).replace(".", ",")} />}
        {r.scaleLabel && <Pill t="Уровень" v={r.scaleLabel} />}
        {r.group && <Pill t="Группа" v={r.group} />}
        {r.decision && <Pill t="Решение" v={r.decision} />}
      </div>
      <div className="space-y-1.5">
        {r.sections.map((s: any) => (
          <div key={s.id}><div className="flex justify-between text-sm"><span>{s.title}</span><b>{num(s.percent)}%</b></div><div className="h-1 bg-[var(--ex-line)]"><div className="h-1 bg-[var(--ex-accent)]" style={{ width: `${s.percent}%` }} /></div></div>
        ))}
      </div>
    </div>
  );
}
const Pill = ({ t, v }: { t: string; v: string }) => <div className="border border-[var(--ex-line)] rounded px-3 py-2 text-center"><div className="text-[13px] ex-muted">{t}</div><div className="font-semibold ex-num">{v}</div></div>;

export function ResultLookup({ info, code, look }: { info: Info; code: string; look: Look }) {
  const [shortId, setShortId] = useState(() => { try { return JSON.parse(localStorage.getItem(`exam_${code}`) || "{}").shortId || ""; } catch { return ""; } });
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [res, setRes] = useState<any>(null);
  // Личная ссылка из письма: токен работы вместо номера и фамилии.
  const [search] = useSearchParams();
  const linkKey = search.get("k") || "";
  const [opening, setOpening] = useState(!!linkKey);
  const check = async (viaLink = false) => {
    setBusy(true); setError(null);
    try {
      const r = await fetch(`/api/exam-public/${code}/result`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(viaLink ? { token: linkKey } : { shortId, name }) });
      const j = await r.json();
      if (!j.success) setError(j.error); else setRes(j);
    } catch { setError("Нет связи с сервером"); }
    finally { setBusy(false); setOpening(false); }
  };
  useEffect(() => { if (linkKey) void check(true); }, [linkKey]);
  const printData = useMemo((): PrintData | null => res?.state === "ready" ? {
    title: res.exam.certificateTitle, examTitle: res.exam.title, student: { name: res.student.name, level: res.student.level, shortId: res.student.shortId },
    orgName: res.org.name, logoUrl: res.org.logoUrl, school: res.school, photo: res.photo, result: res.result,
  } : null, [res]);
  const MSG: Record<string, string> = { pending: "Работа проверяется. Результат появится после публикации.", hidden: "Результаты этого экзамена сообщает организатор.", in_progress: "Работа ещё не сдана.", annulled: "Работа аннулирована организатором." };
  if (res?.state === "ready" && res.page) return (
    <Suspense fallback={<div className="min-h-dvh grid place-items-center ex-muted text-sm">Открываем…</div>}>
      <ResultExperience variant={res.page.variant} data={res.page.data} org={{ name: res.org?.name || info.org.name, logoUrl: res.org?.logoUrl || info.org.logoUrl || null }} mode="live" />
    </Suspense>
  );
  if (opening) return <div className="min-h-dvh grid place-items-center ex-muted text-sm">Открываем…</div>;
  return (
    <Page look={look} org={info.org}>
      <div className="space-y-4">
        <h1>Результат: {info.exam.title}</h1>
        {!res || res.state !== "ready" ? (
          <>
            <Field l="Номер работы"><input className="ex-input ex-num" inputMode="numeric" value={shortId} onChange={e => setShortId(e.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="123456" /></Field>
            <Field l="Фамилия"><input className="ex-input" value={name} onChange={e => setName(e.target.value)} /></Field>
            {error && <div className="text-sm ex-warn">{error}</div>}
            {res && MSG[res.state] && <div className="ex-muted">{MSG[res.state]}</div>}
            <button className="ex-btn primary w-full" disabled={busy || shortId.length < 6 || name.trim().length < 2} onClick={() => void check()}>{busy ? "Ищем…" : "Показать результат"}</button>
          </>
        ) : (
          <>
            <div className="font-semibold">{res.student.name}{res.student.level ? ` · ${res.student.level}` : ""}</div>
            <ResultCard r={res.result} />
            {printData && (
              <div className="flex flex-wrap gap-2 pt-2">
                {res.exam.certificate && <button className="ex-btn primary" onClick={() => openPrint(certificateHTML(printData))}>Сертификат</button>}
                <button className="ex-btn" onClick={() => openPrint(reportHTML(printData))}>Отчёт по темам</button>
              </div>
            )}
          </>
        )}
      </div>
    </Page>
  );
}

