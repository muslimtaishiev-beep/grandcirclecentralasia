import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { AlertTriangle, CalendarClock, ChevronDown, Copy, ImagePlus, Loader2, Megaphone, Pause, Play, Plus, RotateCcw, Send, Trash2, X } from "lucide-react";
import EmailPhone from "../../../components/workspace/EmailPhone";
import { Button, EmptyState, Modal, PageHeader, Spinner, Tabs, card, confirmDialog, input, label, toast, useUrlTab } from "../../../components/ui";
import { orgApi } from "../../../lib/orgApi";
import { emailApi } from "../../../lib/emailTemplatesApi";
import { compressImageToDataUrl } from "../../../lib/compressImage";
import { renderEmail, type EmailOrg, type EmailTemplate } from "../../../shared/emailTemplate";
import { AUDIENCE_CITY, BROADCAST_STATUS, EMPTY_BROADCAST_MAIL, PER_RUN, broadcastProblem, type AudienceCity, type Broadcast } from "../../../shared/broadcasts";
import SubscribersTab from "./SubscribersTab";

const TABS = [{ id: "list", label: "Рассылки" }, { id: "subscribers", label: "Подписчики" }] as const;
type TabId = typeof TABS[number]["id"];
type Item = Broadcast & { error: string };
interface Data { broadcasts: Item[]; org: EmailOrg; fromName: string; sender: string; color: string }
const when = (ms: number) => new Date(ms).toLocaleString("ru-RU", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
const people = (n: number) => { const a = n % 10, b = n % 100; return `${n} ${a === 1 && b !== 11 ? "адрес" : a >= 2 && a <= 4 && (b < 12 || b > 14) ? "адреса" : "адресов"}`; };

export default function BroadcastsPage() {
  const { orgId = "" } = useParams();
  const [tab, setTab] = useUrlTab<TabId>("tab", TABS, "list");
  const [params, setParams] = useSearchParams();
  const id = params.get("id") || "";
  const open = useCallback((next: string) => setParams(next ? { id: next } : {}), [setParams]);
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setError("");
    try { setData(await orgApi<Data & Record<string, unknown>>(`/api/broadcasts/${orgId}`)); } catch (e) { setError((e as Error).message); }
  }, [orgId]);
  useEffect(() => { void load(); }, [load]);
  // Пока что-то уходит — числа обновляются сами.
  const live = !!data?.broadcasts.some(b => b.status === "sending" || (b.status === "scheduled" && b.scheduledAt < Date.now() + 120_000));
  useEffect(() => { if (!live) return; const t = setInterval(() => { if (!document.hidden) void load(); }, 10_000); return () => clearInterval(t); }, [live, load]);

  const create = async (mail: EmailTemplate, city: AudienceCity = "all") => {
    try { const j = await orgApi<{ id: string }>(`/api/broadcasts/${orgId}`, { method: "POST", body: { mail, city } }); await load(); open(j.id); }
    catch (e) { toast.error((e as Error).message); }
  };
  const blank = () => create({ ...EMPTY_BROADCAST_MAIL, ...(data?.color ? { color: data.color } : {}) });

  const cur = id && data ? data.broadcasts.find(b => b.id === id) : undefined;
  return (
    <div className="max-w-7xl mx-auto">
      <PageHeader title={<span className="inline-flex items-center gap-2"><Megaphone className="w-6 h-6 text-[var(--accent)]" /> Рассылки</span>}
        actions={tab === "list" && !cur && data ? <Button variant="primary" icon={<Plus className="w-4 h-4" />} onClick={blank}>Рассылка</Button> : undefined}
        tabs={<Tabs tabs={[...TABS]} value={tab} onChange={t => { if (t === "list") open(""); else setTab(t as TabId); }} />} />
      {tab === "subscribers" ? <SubscribersTab orgId={orgId} />
        : error && !data ? <EmptyState icon={<AlertTriangle />} title={error} action={<Button variant="primary" onClick={load}>Повторить</Button>} />
        : !data ? <Spinner />
        : cur ? <Editor key={cur.id} orgId={orgId} item={cur} data={data} reload={load} onClose={() => open("")} onCopy={() => create(cur.mail, cur.city)} />
        : !data.broadcasts.length ? <EmptyState icon={<Megaphone />} title="Рассылок пока нет" action={<Button variant="primary" icon={<Plus className="w-4 h-4" />} onClick={blank}>Первая рассылка</Button>} />
        : (
          <ul className="space-y-2">
            {data.broadcasts.map(b => (
              <li key={b.id}>
                <button type="button" onClick={() => open(b.id)} className={`${card} w-full text-left p-4 hover:border-[var(--accent)] transition cursor-pointer flex flex-wrap items-center gap-x-4 gap-y-1`}>
                  <span className="flex-1 min-w-[200px] font-semibold text-[var(--text-main)] break-words">{b.mail.subject || "Без темы"}</span>
                  <span className={`text-sm ${b.error ? "text-rose-600" : "text-[var(--text-muted)]"}`}>{summary(b)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
    </div>
  );
}

const summary = (b: Item): string => [
  BROADCAST_STATUS[b.status],
  b.status === "scheduled" ? when(b.scheduledAt) : b.finishedAt && b.status === "done" ? when(b.finishedAt) : "",
  b.startedAt ? `ушло ${b.counts.sent} из ${b.counts.total}` : "",
  b.counts.failed ? `не ушло ${b.counts.failed}` : "",
].filter(Boolean).join(" · ");

function Editor({ orgId, item, data, reload, onClose, onCopy }: { orgId: string; item: Item; data: Data; reload: () => Promise<void>; onClose: () => void; onCopy: () => void }) {
  const base = `/api/broadcasts/${orgId}/${item.id}`;
  const [mail, setMail] = useState<EmailTemplate>(item.mail);
  const [city, setCity] = useState<AudienceCity>(item.city);
  const [busy, setBusy] = useState("");
  const [size, setSize] = useState<Record<AudienceCity, number> | null>(null);
  const [more, setMore] = useState(!!(item.mail.footer || item.mail.imageUrl) || item.mail.logo === "none");
  const [menu, setMenu] = useState(false);
  const [planning, setPlanning] = useState(false);
  const [failed, setFailed] = useState<{ id: string; contact: string; reason: string }[] | null>(null);
  const draft = item.status === "draft";
  const dirty = draft && (JSON.stringify(mail) !== JSON.stringify(item.mail) || city !== item.city);

  useEffect(() => { if (draft) orgApi<{ size: Record<AudienceCity, number> }>(`/api/broadcasts/${orgId}/audience`).then(j => setSize(j.size)).catch(() => setSize(null)); }, [orgId, draft]);
  const { subject, html } = useMemo(() => renderEmail(mail, {}, data.org, window.location.origin, `${window.location.origin}/`), [mail, data.org]);

  const run = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key); setMenu(false);
    try { await fn(); } catch (e) { toast.error((e as Error).message); await reload(); } finally { setBusy(""); }
  };
  const store = () => orgApi(base, { method: "PUT", body: { mail, city } });
  const set = <K extends keyof EmailTemplate>(k: K, v: EmailTemplate[K]) => setMail({ ...mail, [k]: v });
  const n = size?.[city] ?? 0;

  const send = (at = 0) => run("send", async () => {
    const bad = broadcastProblem(mail);
    if (bad) throw new Error(bad);
    if (!at && !(await confirmDialog({ title: `Отправить на ${people(n)}?`, message: `«${mail.subject}» от ${data.fromName || data.org.name}. Отправленное письмо вернуть нельзя.`, confirmLabel: "Отправить" }))) return;
    await store();
    await orgApi(`${base}/send`, { method: "POST", body: { at } });
    setPlanning(false);
    toast.success(at ? `Уйдёт ${when(at)}` : "Отправка началась");
    await reload();
  });
  const act = (path: string) => run(path, async () => { await orgApi(`${base}/${path}`, { method: "POST", body: {} }); await reload(); });
  const remove = () => run("del", async () => {
    if (!(await confirmDialog({ title: "Удалить рассылку?", message: item.startedAt ? "Пропадёт и отчёт о доставке." : undefined, confirmLabel: "Удалить", danger: true }))) return;
    await orgApi(base, { method: "DELETE" }); onClose(); await reload();
  });
  const back = async () => { if (dirty && !(await confirmDialog({ title: "Изменения не сохранены", message: "Выйти без сохранения?", confirmLabel: "Выйти" }))) return; onClose(); };
  const image = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]; e.target.value = "";
    if (file) await run("img", async () => {
      const c = await compressImageToDataUrl(file, { maxSide: 1200, maxBytes: 1_400_000 });
      if ("error" in c) throw new Error(c.error);
      set("imageUrl", (await emailApi(orgId, "/image", { method: "POST", body: JSON.stringify({ dataUrl: c.dataUrl }) })).url);
    });
  };

  const left = Math.max(0, item.counts.total - item.counts.sent - item.counts.failed);
  const minutes = Math.ceil((draft ? n : left) / PER_RUN);
  const done = item.counts.total ? Math.min(100, Math.round(((item.counts.sent + item.counts.failed) / item.counts.total) * 100)) : 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" onClick={back}>← Все рассылки</Button>
        <span className="text-sm text-[var(--text-muted)]">{summary(item)}</span>
        <div className="ml-auto flex flex-wrap gap-2">
          {!draft && <Button icon={<Copy className="w-4 h-4" />} onClick={onCopy}>Создать копию</Button>}
          {(item.status === "sending" || item.status === "scheduled") && <Button icon={<Pause className="w-4 h-4" />} loading={busy === "stop"} onClick={() => act("stop")}>{item.status === "sending" ? "Остановить" : "Снять с расписания"}</Button>}
          {item.status === "stopped" && <Button variant="primary" icon={<Play className="w-4 h-4" />} loading={busy === "send"} onClick={() => act("send")}>Продолжить</Button>}
          {!["sending", "scheduled"].includes(item.status) && <Button variant="ghost" icon={<Trash2 className="w-4 h-4" />} aria-label="Удалить" title="Удалить" loading={busy === "del"} onClick={remove} />}
        </div>
      </div>

      {item.error && <div role="alert" className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-sm text-rose-600 break-words">Отправка остановилась: {item.error}</div>}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_360px] items-start">
        {draft ? (
          <section className={`${card} p-4 sm:p-5 space-y-4 min-w-0`}>
            <label className="block"><span className={label}>Тема</span><input className={input} value={mail.subject} maxLength={200} onChange={e => set("subject", e.target.value)} /></label>
            <label className="block"><span className={label}>Заголовок</span><input className={input} value={mail.title} maxLength={200} onChange={e => set("title", e.target.value)} /></label>
            <label className="block"><span className={label}>Текст</span><textarea rows={10} className={`${input} leading-relaxed`} value={mail.body} maxLength={5000} placeholder="Пустая строка — новый абзац, **так** — жирный" onChange={e => set("body", e.target.value)} /></label>
            <div className="grid sm:grid-cols-2 gap-3">
              <label className="block"><span className={label}>Кнопка</span><input className={input} value={mail.buttonText} maxLength={60} placeholder="Купить билет" onChange={e => set("buttonText", e.target.value)} /></label>
              <label className="block"><span className={label}>Ссылка кнопки</span><input className={input} type="url" value={mail.buttonUrl} placeholder="https://…" onChange={e => set("buttonUrl", e.target.value)} /></label>
            </div>
            <div>
              <button type="button" onClick={() => setMore(m => !m)} aria-expanded={more} className="inline-flex items-center gap-1 text-sm text-[var(--text-muted)] hover:text-[var(--text-main)] cursor-pointer"><ChevronDown className={`w-4 h-4 transition-transform ${more ? "rotate-180" : ""}`} /> Оформление</button>
              {more && (
                <div className="mt-3 space-y-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg text-sm font-medium border border-[var(--border-color)] text-[var(--text-main)] hover:bg-[var(--bg-surface-hover)] cursor-pointer">
                      {busy === "img" ? <Loader2 className="w-4 h-4 animate-spin" /> : <ImagePlus className="w-4 h-4" />} {mail.imageUrl ? "Заменить картинку" : "Картинка"}
                      <input type="file" accept="image/*" className="sr-only" onChange={image} />
                    </label>
                    {mail.imageUrl && <Button icon={<X className="w-4 h-4" />} onClick={() => set("imageUrl", "")}>Убрать</Button>}
                    <label className="inline-flex items-center gap-2 text-sm text-[var(--text-main)]">Цвет <input type="color" className="h-9 w-12 rounded-lg border border-[var(--border-color)] bg-transparent cursor-pointer" value={mail.color} onChange={e => set("color", e.target.value)} /></label>
                    <label className="inline-flex items-center gap-2 text-sm text-[var(--text-main)] cursor-pointer"><input type="checkbox" className="w-4 h-4 accent-[var(--accent)]" checked={mail.logo !== "none"} onChange={e => set("logo", e.target.checked ? "org" : "none")} /> Логотип</label>
                  </div>
                  <label className="block"><span className={label}>Подпись</span><textarea rows={2} className={input} value={mail.footer} maxLength={500} placeholder={data.org.signature || ""} onChange={e => set("footer", e.target.value)} /></label>
                </div>
              )}
            </div>
            <fieldset>
              <legend className={label}>Кому</legend>
              <div className="flex flex-wrap gap-1.5">
                {AUDIENCE_CITY.map(c => (
                  <button key={c.id} type="button" aria-pressed={city === c.id} onClick={() => setCity(c.id)}
                    className={`px-3 py-1.5 rounded-lg text-sm border transition cursor-pointer ${city === c.id ? "border-[var(--accent)] bg-[var(--accent)]/10 text-[var(--accent)] font-semibold" : "border-[var(--border-color)] text-[var(--text-main)]"}`}>{c.label}{size && <span className="ml-1.5 tabular-nums opacity-70">{size[c.id]}</span>}</button>
                ))}
              </div>
            </fieldset>
            {!data.sender && <p className="text-sm text-rose-600">Почта для отправки не настроена: «Письма» → «Отправитель».</p>}
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <div className="relative inline-flex">
                <Button variant="primary" className="rounded-r-none" icon={<Send className="w-4 h-4" />} loading={busy === "send"} disabled={!n || !data.sender || !!busy} onClick={() => send()}>Отправить</Button>
                <Button variant="primary" className="rounded-l-none !px-2 border-l border-l-white/30" aria-label="Другие способы отправки" aria-expanded={menu} disabled={!data.sender || !!busy} onClick={() => setMenu(m => !m)}><ChevronDown className="w-4 h-4" /></Button>
                {menu && (
                  <div className="absolute left-0 bottom-full mb-1.5 z-20 w-56 rounded-xl border border-[var(--border-color)] bg-[var(--bg-surface)] shadow-xl p-1.5">
                    <button type="button" className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-sm text-left text-[var(--text-main)] hover:bg-[var(--bg-surface-hover)] cursor-pointer" onClick={() => { setMenu(false); setPlanning(true); }}><CalendarClock className="w-4 h-4" /> Отправить позже</button>
                  </div>
                )}
              </div>
              <Button loading={busy === "save"} disabled={!dirty || !!busy} onClick={() => run("save", async () => { await store(); await reload(); toast.success("Сохранено"); })}>Сохранить</Button>
              <Button loading={busy === "test"} disabled={!!busy} onClick={() => run("test", async () => { const j = await orgApi<{ to: string }>(`/api/broadcasts/${orgId}/test`, { method: "POST", body: { mail, city } }); toast.success(`Отправлено на ${j.to}`); })}>Отправить себе</Button>
              {n > PER_RUN && <span className="text-sm text-[var(--text-muted)]">Займёт около {minutes} мин</span>}
            </div>
          </section>
        ) : (
          <section className={`${card} p-4 sm:p-5 space-y-4 min-w-0`}>
            {item.status === "scheduled" ? <p className="text-[var(--text-main)]">Уйдёт {when(item.scheduledAt)}: {AUDIENCE_CITY.find(c => c.id === item.city)!.label.toLowerCase()}.</p> : <>
              <div className="h-2.5 rounded-full bg-[var(--bg-surface-hover)] overflow-hidden" role="progressbar" aria-valuenow={done} aria-valuemin={0} aria-valuemax={100} aria-label="Отправлено"><div className="h-full bg-[var(--accent)] transition-[width] duration-500" style={{ width: `${done}%` }} /></div>
              <dl className="grid grid-cols-3 gap-3">
                {([["Всего", item.counts.total], ["Ушло", item.counts.sent], ["Не ушло", item.counts.failed]] as const).map(([t, v]) => <div key={t}><dt className="text-xs text-[var(--text-muted)]">{t}</dt><dd className={`text-2xl font-bold tabular-nums ${t === "Не ушло" && v ? "text-rose-600" : "text-[var(--text-main)]"}`}>{v}</dd></div>)}
              </dl>
              {item.status === "sending" && <p className="text-sm text-[var(--text-muted)]">Осталось около {Math.max(1, minutes)} мин. Страницу можно закрыть.</p>}
              {item.counts.failed > 0 && item.status !== "sending" && (
                <div className="flex flex-wrap gap-2">
                  <Button icon={<RotateCcw className="w-4 h-4" />} loading={busy === "retry"} onClick={() => act("retry")}>Повторить неотправленные</Button>
                  <Button variant="ghost" loading={busy === "failed"} onClick={() => run("failed", async () => setFailed((await orgApi<{ failed: { id: string; contact: string; reason: string }[] }>(`${base}/failed`)).failed))}>Кому не ушло</Button>
                </div>
              )}
            </>}
          </section>
        )}
        <EmailPhone subject={subject} html={html} sender={data.fromName || data.org.name || "Организация"} color={mail.color} />
      </div>

      {planning && <PlanModal busy={busy === "send"} onClose={() => setPlanning(false)} onPick={send} />}
      {failed && (
        <Modal title="Кому не ушло" onClose={() => setFailed(null)} wide>
          <ul className="divide-y divide-[var(--border-color)] text-sm">{failed.map(f => <li key={f.id} className="py-2"><div className="font-medium text-[var(--text-main)] break-all">{f.contact}</div><div className="text-[var(--text-muted)] break-words">{f.reason}</div></li>)}</ul>
        </Modal>
      )}
    </div>
  );
}

function PlanModal({ busy, onClose, onPick }: { busy: boolean; onClose: () => void; onPick: (at: number) => void }) {
  const local = (ms: number) => new Date(ms - new Date(ms).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  const [v, setV] = useState(() => local(Math.ceil((Date.now() + 3_600_000) / 3_600_000) * 3_600_000));
  const at = new Date(v).getTime();
  return (
    <Modal title="Отправить позже" onClose={onClose}>
      <div className="space-y-4">
        <label className="block"><span className={label}>Дата и время</span><input type="datetime-local" className={input} min={local(Date.now())} value={v} onChange={e => setV(e.target.value)} /></label>
        <Button variant="primary" loading={busy} disabled={!(at > Date.now() + 60_000)} onClick={() => onPick(at)}>Запланировать</Button>
      </div>
    </Modal>
  );
}
