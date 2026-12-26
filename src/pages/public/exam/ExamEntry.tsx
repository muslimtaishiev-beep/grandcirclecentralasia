import React, { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { CODE_ABC, formatCode, normalizeCode, TRANSFER_LEN } from "../../../shared/examSecurity";
import { call, examUrl, readJson, writeJson } from "./api";
import { bridge } from "./bridge";
import { Page } from "./Page";
import { useLook } from "./look";

const CODE_LEN = 7;
/** Код теста (7 знаков) открывает анкету; код переноса (8) — продолжение работы на этом компьютере. */
export function CodeForm() {
  const go = useNavigate();
  const [code, setCode] = useState(""); const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setError("");
    try {
      if (code.length === TRANSFER_LEN) {
        const r = await call<{ examCode: string; token: string; shortId: string }>("/api/exam-public/transfer", { code });
        for (const k of ["_pending", "_copy", "_marks", "_events"]) writeJson(`exam_${r.examCode}${k}`, null);
        writeJson(`exam_${r.examCode}`, { token: r.token, shortId: r.shortId });
        go(`/exam/${r.examCode}`);
      } else { await call(examUrl(code)); go(`/exam/${code}`); }
    } catch (x) { setError((x as Error).message); } finally { setBusy(false); }
  };
  const odd = [...code].find(c => !CODE_ABC.includes(c));
  return (
    <form onSubmit={submit} className="space-y-4">
      <label className="block"><span className="block text-sm mb-1.5">Код теста</span>
        <input autoFocus className="ex-input ex-num !text-3xl !py-3 text-center tracking-[0.18em]" autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder="ABC-DEFG"
          value={formatCode(code)} onChange={e => { setCode(normalizeCode(e.target.value).slice(0, TRANSFER_LEN)); setError(""); }} aria-invalid={!!error} /></label>
      {(error || odd) && <p className="ex-warn" role="alert">{error || `Знака «${odd}» в кодах не бывает. Проверьте код.`}</p>}
      <button className="ex-btn primary w-full" disabled={busy || code.length < CODE_LEN}>{busy ? "Проверяем…" : code.length === TRANSFER_LEN ? "Продолжить работу" : "Открыть"}</button>
    </form>
  );
}

export default function ExamEntry() {
  const [look] = useLook();
  const mine = lastWork();
  return (
    <Page look={look}>
      <h1 className="mb-6">Экзамен</h1>
      <CodeForm />
      {mine && <p className="mt-6">Начатая работа <Link className="ex-link ex-num" to={`/exam/${mine.code}`}>{formatCode(mine.code)}, номер {mine.shortId}</Link></p>}
      {!bridge() && <p className="mt-6"><Link className="ex-link" to="/app">Приложение для Mac и Windows</Link></p>}
    </Page>
  );
}
/** Незаконченная работа на этом устройстве: копия ответов удаляется после сдачи. */
export function lastWork(): { code: string; shortId: string } | null {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const m = /^exam_([A-Z0-9]{5,10})_copy$/.exec(localStorage.key(i) || "");
      const w = m && readJson<{ token?: string; shortId?: string }>(`exam_${m[1]}`, {});
      if (m && w && w.token) return { code: m[1], shortId: w.shortId || "" };
    }
  } catch { /* хранилище недоступно */ }
  return null;
}
