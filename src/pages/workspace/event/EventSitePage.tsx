import React, { useCallback, useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { AlertTriangle, ArrowDown, ArrowUp, ExternalLink, Globe, ImagePlus, Loader2, Plus, Trash2 } from "lucide-react";
import { Button, EmptyState, PageHeader, Spinner, Tabs, card, input, label, toast, useUrlTab } from "../../../components/ui";
import { orgApi } from "../../../lib/orgApi";
import { emailApi } from "../../../lib/emailTemplatesApi";
import { compressImageToDataUrl } from "../../../lib/compressImage";
import { SITE_VARS, signupReady, type EventSite } from "../../../shared/eventSite";

/** Сайт мероприятия: всё, что гость видит на странице, — вкладками; сохраняется одной кнопкой. */
const TABS = [
  { id: "main", label: "Основное" }, { id: "program", label: "Программа" }, { id: "speakers", label: "Спикеры" },
  { id: "partners", label: "Партнёры" }, { id: "faq", label: "Вопросы" }, { id: "signup", label: "Контакты и политика" },
] as const;
type TabId = typeof TABS[number]["id"];
const newId = () => crypto.randomUUID().slice(0, 12);

export default function EventSitePage() {
  const { orgId = "" } = useParams();
  const [tab, setTab] = useUrlTab<TabId>("tab", TABS, "main");
  const [saved, setSaved] = useState<EventSite | null>(null);
  const [f, setF] = useState<EventSite | null>(null);
  const [isMain, setIsMain] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError("");
    try {
      const j = await orgApi<{ site: EventSite; isMain: boolean }>(`/api/event-site/${orgId}/content`);
      setSaved(j.site); setF(j.site); setIsMain(j.isMain);
    } catch (e) { setError((e as Error).message); }
  }, [orgId]);
  useEffect(() => { void load(); }, [load]);

  const dirty = !!f && !!saved && JSON.stringify(f) !== JSON.stringify(saved);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  if (error) return <EmptyState icon={<AlertTriangle />} title={error} action={<Button variant="primary" onClick={load}>Повторить</Button>} />;
  if (!f) return <Spinner />;

  const set = <K extends keyof EventSite>(k: K, v: EventSite[K]) => setF({ ...f, [k]: v });
  const text = (k: "venue" | "address" | "tagline" | "ticketUrl" | "ticketNote" | "instagram" | "speakersNote" | "trustTitle" | "partnersNote", title: string, placeholder?: string) => (
    <label className="block"><span className={label}>{title}</span><input className={input} value={f[k]} placeholder={placeholder} onChange={e => set(k, e.target.value)} /></label>
  );
  const save = async () => {
    setBusy(true);
    try {
      const j = await orgApi<{ site: EventSite }>(`/api/event-site/${orgId}/content`, { method: "PUT", body: { site: f } });
      setSaved(j.site); setF(j.site);
      toast.success("Сохранено. На сайте появится в течение минуты");
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <div className="max-w-4xl mx-auto pb-20">
      <PageHeader title={<span className="inline-flex items-center gap-2"><Globe className="w-6 h-6 text-[var(--accent)]" /> Сайт</span>}
        actions={<>
          {isMain && <a href="/" target="_blank" rel="noopener"><Button icon={<ExternalLink className="w-4 h-4" />}>Открыть сайт</Button></a>}
          <Button variant="primary" loading={busy} disabled={!dirty} onClick={save}>Сохранить</Button>
        </>}
        tabs={<Tabs tabs={[...TABS]} value={tab} onChange={id => setTab(id as TabId)} />} />

      {tab === "main" && (
        <section className={`${card} p-4 sm:p-5 space-y-4`}>
          <div className="grid sm:grid-cols-2 gap-4">
            <label className="block"><span className={label}>Дата</span><input type="date" className={input} value={f.date} onChange={e => set("date", e.target.value)} /></label>
            <label className="block"><span className={label}>Начало</span><input type="time" className={input} value={f.time} onChange={e => set("time", e.target.value)} /></label>
            {text("venue", "Место")}
            {text("address", "Адрес")}
          </div>
          {text("tagline", "О чём форум, на первом экране")}
          <div className="grid sm:grid-cols-[140px_1fr] gap-4">
            <label className="block"><span className={label}>Цена, сом</span><input type="number" min={0} className={input} value={f.price || ""} onChange={e => set("price", Number(e.target.value) || 0)} /></label>
            {text("ticketUrl", "Где купить билет", "https://widget.ticket.kg/…")}
          </div>
          {text("ticketNote", "Строка под билетом")}
          {text("instagram", "Instagram", "youthleadnetwork")}
          {text("trustTitle", "Заголовок блока о форуме")}
          <label className="block"><span className={label}>Текст блока о форуме</span><textarea rows={3} className={input} value={f.trustText} onChange={e => set("trustText", e.target.value)} /></label>
        </section>
      )}

      {tab === "program" && (
        <Items items={f.program} onChange={v => set("program", v)} blank={() => ({ title: "", text: "" })} add="Пункт программы" max={12}>
          {(x, up) => <>
            <input className={`${input} font-semibold`} aria-label="Название" placeholder="Название" value={x.title} onChange={e => up({ title: e.target.value })} />
            <textarea rows={2} className={input} aria-label="Описание" placeholder="Описание" value={x.text} onChange={e => up({ text: e.target.value })} />
          </>}
        </Items>
      )}

      {tab === "speakers" && <div className="space-y-4">
        <div className={`${card} p-4`}>{text("speakersNote", "Текст рядом с заголовком")}</div>
        <Items items={f.speakers} onChange={v => set("speakers", v)} blank={() => ({ id: newId(), name: "", role: "", photo: "", about: "" })} add="Спикер" max={40}>
          {(x, up) => (
            <div className="flex gap-3">
              <Picture orgId={orgId} src={x.photo} onChange={photo => up({ photo })} shape="w-20 h-[100px] object-cover" title="Фото" />
              <div className="flex-1 min-w-0 space-y-2">
                <input className={`${input} font-semibold`} aria-label="Имя" placeholder="Имя и фамилия" value={x.name} onChange={e => up({ name: e.target.value })} />
                <input className={input} aria-label="Кто это" placeholder="Кто это: должность, компания" value={x.role} onChange={e => up({ role: e.target.value })} />
                <textarea rows={3} maxLength={1500} className={input} aria-label="О спикере" placeholder="О спикере" value={x.about} onChange={e => up({ about: e.target.value })} />
              </div>
            </div>
          )}
        </Items>
      </div>}

      {tab === "partners" && <div className="space-y-4">
        <div className={`${card} p-4`}>{text("partnersNote", "Приглашение партнёрам")}</div>
        <Items items={f.partners} onChange={v => set("partners", v)} blank={() => ({ id: newId(), name: "", logo: "", url: "" })} add="Партнёр" max={40}>
          {(x, up) => (
            <div className="flex gap-3">
              <Picture orgId={orgId} src={x.logo} onChange={logo => up({ logo })} shape="w-28 h-20 object-contain p-1.5" title="Логотип" />
              <div className="flex-1 min-w-0 space-y-2">
                <input className={`${input} font-semibold`} aria-label="Название" placeholder="Название" value={x.name} onChange={e => up({ name: e.target.value })} />
                <input className={input} aria-label="Сайт" placeholder="https://… (необязательно)" value={x.url} onChange={e => up({ url: e.target.value })} />
              </div>
            </div>
          )}
        </Items>
      </div>}

      {tab === "faq" && <div className="space-y-4">
        <Items items={f.faq} onChange={v => set("faq", v)} blank={() => ({ q: "", a: "" })} add="Вопрос" max={30}>
          {(x, up) => <>
            <input className={`${input} font-semibold`} aria-label="Вопрос" placeholder="Вопрос" value={x.q} onChange={e => up({ q: e.target.value })} />
            <textarea rows={2} className={input} aria-label="Ответ" placeholder="Ответ" value={x.a} onChange={e => up({ a: e.target.value })} />
          </>}
        </Items>
        <p className="text-xs text-[var(--text-muted)]">Подставятся сами: {SITE_VARS.map(v => `{{${v}}}`).join(", ")}</p>
      </div>}

      {tab === "signup" && (
        <section className={`${card} p-4 sm:p-5 space-y-4`}>
          <label className="flex items-center gap-3 text-sm font-medium text-[var(--text-main)] cursor-pointer">
            <input type="checkbox" className="w-5 h-5 accent-[var(--accent)]" checked={f.signup.on} onChange={e => set("signup", { ...f.signup, on: e.target.checked })} /> Принимать контакты на сайте
          </label>
          {f.signup.on && !signupReady(f.signup) && <p className="text-sm text-rose-600">Заполните все три поля: без них нельзя взять согласие.</p>}
          {([["operator", "Кто отвечает за данные"], ["email", "Почта для обращений о данных"], ["place", "Где хранятся контакты: сервис и страна"]] as const).map(([k, t]) => (
            <label key={k} className="block"><span className={label}>{t}</span><input className={input} type={k === "email" ? "email" : "text"} value={f.signup[k]} onChange={e => set("signup", { ...f.signup, [k]: e.target.value })} /></label>
          ))}
          {isMain && <a href="/#policy" target="_blank" rel="noopener" className="inline-flex items-center gap-1.5 text-sm text-[var(--accent)] hover:underline"><ExternalLink className="w-4 h-4" /> Политика на сайте</a>}
        </section>
      )}
    </div>
  );
}

/** Список карточек: добавить, переставить, убрать. */
function Items<T extends object>({ items, onChange, blank, add, max, children }: {
  items: T[]; onChange: (v: T[]) => void; blank: () => T; add: string; max: number;
  children: (x: T, up: (p: Partial<T>) => void) => React.ReactNode;
}) {
  const move = (i: number, d: number) => { const n = [...items]; [n[i], n[i + d]] = [n[i + d], n[i]]; onChange(n); };
  const icon = "p-2 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-30 cursor-pointer disabled:cursor-default";
  return (
    <div className="space-y-3">
      {items.map((x, i) => (
        <div key={(x as { id?: string }).id || i} className={`${card} p-3 sm:p-4 flex gap-2`}>
          <div className="flex-1 min-w-0 space-y-2">{children(x, p => onChange(items.map((y, k) => (k === i ? { ...y, ...p } : y))))}</div>
          <div className="flex flex-col shrink-0">
            <button type="button" className={icon} disabled={i === 0} onClick={() => move(i, -1)} aria-label="Выше" title="Выше"><ArrowUp className="w-4 h-4" /></button>
            <button type="button" className={icon} disabled={i === items.length - 1} onClick={() => move(i, 1)} aria-label="Ниже" title="Ниже"><ArrowDown className="w-4 h-4" /></button>
            <button type="button" className={`${icon} hover:!text-rose-600`} onClick={() => onChange(items.filter((_, k) => k !== i))} aria-label="Убрать" title="Убрать"><Trash2 className="w-4 h-4" /></button>
          </div>
        </div>
      ))}
      {items.length < max && <Button icon={<Plus className="w-4 h-4" />} onClick={() => onChange([...items, blank()])}>{add}</Button>}
    </div>
  );
}

function Picture({ orgId, src, onChange, shape, title }: { orgId: string; src: string; onChange: (url: string) => void; shape: string; title: string }) {
  const [busy, setBusy] = useState(false);
  const pick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]; e.target.value = "";
    if (!file) return;
    setBusy(true);
    try {
      const c = await compressImageToDataUrl(file, { maxSide: 1000, maxBytes: 1_400_000 });
      if ("error" in c) throw new Error(c.error);
      onChange((await emailApi(orgId, "/image", { method: "POST", body: JSON.stringify({ dataUrl: c.dataUrl }) })).url);
    } catch (err) { toast.error((err as Error).message); } finally { setBusy(false); }
  };
  return (
    <label className="shrink-0 cursor-pointer group" title={src ? `Заменить: ${title.toLowerCase()}` : title}>
      {busy || !src
        ? <span className={`${shape} rounded-lg border border-dashed border-[var(--border-color)] group-hover:border-[var(--accent)] text-[var(--text-muted)] flex flex-col items-center justify-center gap-1 text-xs`}>{busy ? <Loader2 className="w-5 h-5 animate-spin" /> : <ImagePlus className="w-5 h-5" />}{title}</span>
        : <img src={src} alt={title} className={`${shape} rounded-lg border border-[var(--border-color)] bg-white group-hover:border-[var(--accent)]`} />}
      <input type="file" accept="image/*" className="sr-only" onChange={pick} disabled={busy} />
    </label>
  );
}
