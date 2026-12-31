import React, { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, Download, Plus, RefreshCw, Trash2, Users } from "lucide-react";
import { Button, EmptyState, Modal, Spinner, Table, confirmDialog, input, label, toast } from "../../../components/ui";
import { orgApi } from "../../../lib/orgApi";
import { SUBSCRIBER_STATUS, type Subscriber, type SubscriberStatus } from "../../../shared/broadcasts";
import ContactLinks from "./ContactLinks";

const day = (ms: number) => (ms ? new Date(ms).toLocaleDateString("ru-RU") : "");
const CITY = { yes: "Из города форума", no: "Из другого места" } as const;
const PAGE = 100;

export default function SubscribersTab({ orgId }: { orgId: string }) {
  const [list, setList] = useState<Subscriber[] | null>(null);
  const [error, setError] = useState("");
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<SubscriberStatus | "">("active");
  const [channel, setChannel] = useState<"" | "email" | "phone">("");
  const [limit, setLimit] = useState(PAGE);
  const [adding, setAdding] = useState(false);
  const base = `/api/broadcasts/${orgId}/subscribers`;

  const load = useCallback(async () => {
    setError("");
    try { setList((await orgApi<{ subscribers: Subscriber[] }>(base)).subscribers); } catch (e) { setError((e as Error).message); }
  }, [base]);
  useEffect(() => { void load(); }, [load]);

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase(), digits = s.replace(/\D/g, "");
    return (list || []).filter(x => (!status || x.status === status) && (!channel || x.channel === channel)
      && (!s || x.contact.includes(s) || (digits.length > 2 && x.channel === "phone" && x.contact.includes(digits))));
  }, [list, q, status, channel]);

  const remove = async (s: Subscriber) => {
    if (!(await confirmDialog({ title: `Удалить ${s.contact}?`, confirmLabel: "Удалить", danger: true }))) return;
    try { await orgApi(`${base}/${s.id}`, { method: "DELETE" }); setList(l => l && l.filter(x => x.id !== s.id)); } catch (e) { toast.error((e as Error).message); }
  };
  const resend = async (s: Subscriber) => {
    try { await orgApi(`${base}/${s.id}/resend`, { method: "POST" }); toast.success("Письмо отправлено"); void load(); } catch (e) { toast.error((e as Error).message); }
  };
  const csv = () => {
    // Ячейка с «=», «+», «-», «@» в начале в Excel становится формулой — впереди ставим апостроф.
    const cell = (v: string) => `"${(/^[=+\-@\t\r]/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"`;
    const rows = [["Контакт", "Состояние", "Откуда", "Подписан", "Согласие"], ...shown.map(s => [s.contact, SUBSCRIBER_STATUS[s.status], s.city ? CITY[s.city] : "", day(s.confirmedAt), s.consent])];
    const url = URL.createObjectURL(new Blob(["\uFEFF" + rows.map(r => r.map(cell).join(";")).join("\r\n")], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a"); a.href = url; a.download = "Подписчики.csv"; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  if (error) return <EmptyState icon={<AlertTriangle />} title={error} action={<Button variant="primary" onClick={load}>Повторить</Button>} />;
  if (!list) return <Spinner />;
  const sel = `${input} !w-auto`;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <input className={`${input} sm:!w-64`} type="search" placeholder="Почта или телефон" aria-label="Поиск" value={q} onChange={e => { setQ(e.target.value); setLimit(PAGE); }} />
        <select className={sel} aria-label="Состояние" value={status} onChange={e => { setStatus(e.target.value as SubscriberStatus | ""); setLimit(PAGE); }}>
          <option value="">Все состояния</option>
          {(Object.keys(SUBSCRIBER_STATUS) as SubscriberStatus[]).map(k => <option key={k} value={k}>{SUBSCRIBER_STATUS[k]}</option>)}
        </select>
        <select className={sel} aria-label="Вид контакта" value={channel} onChange={e => { setChannel(e.target.value as "" | "email" | "phone"); setLimit(PAGE); }}>
          <option value="">Почта и телефоны</option><option value="email">Почта</option><option value="phone">Телефоны</option>
        </select>
        <span className="text-sm text-[var(--text-muted)] tabular-nums">{shown.length}</span>
        <div className="ml-auto flex gap-2">
          <Button icon={<Download className="w-4 h-4" />} disabled={!shown.length} onClick={csv}>Скачать</Button>
          <Button icon={<Plus className="w-4 h-4" />} onClick={() => setAdding(true)}>Добавить</Button>
        </div>
      </div>
      {!shown.length ? <EmptyState icon={<Users />} title={list.length ? "Никого не нашлось" : "Подписчиков пока нет"} /> : (
        <Table minWidth={620}>
          <thead><tr><th>Контакт</th><th>Состояние</th><th>Откуда</th><th>Подписан</th><th /></tr></thead>
          <tbody>
            {shown.slice(0, limit).map(s => (
              <tr key={s.id}>
                <td><ContactLinks channel={s.channel} contact={s.contact} /></td>
                <td>{SUBSCRIBER_STATUS[s.status]}{s.status === "pending" && s.mailError && <div className="text-xs text-rose-600 max-w-56">Письмо не ушло: {s.mailError}</div>}</td>
                <td className="text-[var(--text-muted)]">{s.city ? CITY[s.city] : ""}</td>
                <td className="tabular-nums">{day(s.confirmedAt)}</td>
                <td className="whitespace-nowrap text-right">
                  {s.status === "pending" && <Button size="sm" variant="ghost" icon={<RefreshCw className="w-4 h-4" />} title="Отправить письмо ещё раз" aria-label="Отправить письмо ещё раз" onClick={() => resend(s)} />}
                  <Button size="sm" variant="ghost" icon={<Trash2 className="w-4 h-4" />} title="Удалить" aria-label="Удалить" onClick={() => remove(s)} />
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {shown.length > limit && <div className="text-center"><Button onClick={() => setLimit(l => l + PAGE)}>Показать ещё</Button></div>}
      {adding && <AddModal base={base} onClose={() => setAdding(false)} onDone={() => { setAdding(false); setStatus(""); void load(); }} />}
    </div>
  );
}

function AddModal({ base, onClose, onDone }: { base: string; onClose: () => void; onDone: () => void }) {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true);
    try {
      const j = await orgApi<{ status: string }>(base, { method: "POST", body: { email } });
      toast.success(j.status === "active" ? "Уже подписан" : "Отправили письмо: подписка начнётся, когда человек подтвердит");
      onDone();
    } catch (err) { toast.error((err as Error).message); setBusy(false); }
  };
  return (
    <Modal title="Добавить подписчика" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <label className="block"><span className={label}>Почта</span><input autoFocus required type="email" className={input} value={email} onChange={e => setEmail(e.target.value)} /></label>
        <Button variant="primary" type="submit" loading={busy}>Отправить письмо с подтверждением</Button>
      </form>
    </Modal>
  );
}
