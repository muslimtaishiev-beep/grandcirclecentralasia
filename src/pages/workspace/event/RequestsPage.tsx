import React, { useCallback, useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { AlertTriangle, LifeBuoy, Trash2 } from "lucide-react";
import { Button, EmptyState, PageHeader, Spinner, Tabs, card, confirmDialog, input, toast, useUrlTab } from "../../../components/ui";
import { orgApi } from "../../../lib/orgApi";
import { HELP_REASONS, HELP_STATUSES, type HelpStatus } from "../../../shared/eventSite";
import ContactLinks from "./ContactLinks";

interface Req { id: string; channel: "email" | "phone"; contact: string; reason: string; city: "yes" | "no" | null; status: HelpStatus; note: string; createdAt: number; byName: string }
const when = (ms: number) => new Date(ms).toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** Обращения с сайта: кто не купил билет и попросил связаться. */
export default function RequestsPage() {
  const { orgId = "" } = useParams();
  const [tab, setTab] = useUrlTab<HelpStatus>("status", HELP_STATUSES, "new");
  const [list, setList] = useState<Req[] | null>(null);
  const [error, setError] = useState("");
  const base = `/api/event-site/${orgId}/requests`;

  const load = useCallback(async () => {
    setError("");
    try { setList((await orgApi<{ requests: Req[] }>(base)).requests); } catch (e) { setError((e as Error).message); }
  }, [base]);
  useEffect(() => { void load(); }, [load]);

  const patch = async (r: Req, p: Partial<Pick<Req, "status" | "note">>) => {
    setList(l => l && l.map(x => (x.id === r.id ? { ...x, ...p } : x)));
    try { await orgApi(`${base}/${r.id}`, { method: "PATCH", body: p }); } catch (e) { toast.error((e as Error).message); void load(); }
  };
  const remove = async (r: Req) => {
    if (!(await confirmDialog({ title: `Удалить обращение ${r.contact}?`, confirmLabel: "Удалить", danger: true }))) return;
    try { await orgApi(`${base}/${r.id}`, { method: "DELETE" }); setList(l => l && l.filter(x => x.id !== r.id)); } catch (e) { toast.error((e as Error).message); }
  };

  const shown = (list || []).filter(r => r.status === tab);
  return (
    <div className="max-w-4xl mx-auto">
      <PageHeader title={<span className="inline-flex items-center gap-2"><LifeBuoy className="w-6 h-6 text-[var(--accent)]" /> Обращения</span>}
        tabs={<Tabs tabs={HELP_STATUSES.map(s => ({ ...s, count: list ? list.filter(r => r.status === s.id).length : undefined }))} value={tab} onChange={id => setTab(id as HelpStatus)} />} />
      {error ? <EmptyState icon={<AlertTriangle />} title={error} action={<Button variant="primary" onClick={load}>Повторить</Button>} />
        : !list ? <Spinner />
        : !shown.length ? <EmptyState icon={<LifeBuoy />} title={tab === "new" ? "Новых обращений нет" : "Здесь пусто"} />
        : (
          <ul className="space-y-3">
            {shown.map(r => (
              <li key={r.id} className={`${card} p-4`}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 text-[var(--text-main)]">
                    <ContactLinks channel={r.channel} contact={r.contact} />
                    <div className="text-sm text-[var(--text-muted)]">{[HELP_REASONS[r.reason], r.city === "no" ? "не из города форума" : "", when(r.createdAt), r.byName].filter(Boolean).join(" · ")}</div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {HELP_STATUSES.filter(s => s.id !== r.status).map(s => <Button key={s.id} size="sm" onClick={() => patch(r, { status: s.id })}>{s.id === "new" ? "Вернуть в новые" : s.label}</Button>)}
                    <Button size="sm" variant="ghost" icon={<Trash2 className="w-4 h-4" />} aria-label="Удалить" title="Удалить" onClick={() => remove(r)} />
                  </div>
                </div>
                <input className={`${input} mt-3`} aria-label="Заметка" placeholder="Заметка" defaultValue={r.note} maxLength={500}
                  onBlur={e => { const note = e.target.value.trim(); if (note !== r.note) void patch(r, { note }); }} />
              </li>
            ))}
          </ul>
        )}
    </div>
  );
}
