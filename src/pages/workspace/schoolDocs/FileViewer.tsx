import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { JSONContent } from "@tiptap/core";
import { ArrowLeft, Check, Download, FileText, History, Loader2, MessageSquare, Pencil, Shield, X } from "lucide-react";
import { Button, Modal, Spinner, confirmDialog, input, toast } from "../../../components/ui";
import type { ApiError } from "../../../lib/eduApi";
import type { CommentAnchor, CommentType, DocComment } from "../../../shared/docComments";
import { extOf, fmtSize } from "../../../shared/schoolDocs";
import CommentsPanel from "../../../components/editor/CommentsPanel";
import { putFile, type DocsApi, type OpenFile } from "./docsApi";
import type { FsSheet } from "../../../components/editor/sheetIO";

const RichEditor = lazy(() => import("../../../components/editor/RichEditor"));
const SheetEditor = lazy(() => import("../../../components/editor/SheetEditor"));
/** Содержимое редактора: документ (TipTap) или листы таблицы. */
type Body = JSONContent | FsSheet[];

/**
 * Файл на весь экран: документ, справа комментарии, внизу справа —
 * «Редактировать» (если можно). Правит один человек: метка продлевается,
 * черновик сохраняется сам, файл (.docx/.txt) пересобирается версией.
 */
const fmt = (ms: number) => new Date(ms).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit" });
const newSession = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, "0")).join("");
const lostErr = (e: unknown) => (e as ApiError)?.status === 409 && !!(e as ApiError).data?.lost;
const VERSION_EVERY = 30_000;

type Status = "" | "saving" | "saved" | "error";

export default function FileViewer({ api, fileId, focusComment, startEditing, onClose, onChanged }: {
  api: DocsApi; fileId: string; focusComment?: string | null; startEditing?: boolean; onClose: () => void; onChanged?: () => void;
}) {
  const [d, setD] = useState<OpenFile | null>(null);
  const [content, setContent] = useState<{ key: string; value: JSONContent | string | FsSheet[] } | null>(null);
  const [loadError, setLoadError] = useState("");
  const [mode, setMode] = useState<"view" | "edit">("view");
  const [status, setStatus] = useState<Status>("");
  const [comments, setComments] = useState<DocComment[]>([]);
  const [active, setActive] = useState<string | null>(focusComment || null);
  const [lost, setLost] = useState<Set<string>>(new Set());
  const [panel, setPanel] = useState(false);
  const [modal, setModal] = useState<null | "share" | "versions">(null);
  // Картинки, которые браузер не смог показать: править такой файл — значит потерять их.
  const [lostImages, setLostImages] = useState(0);

  const ext = d ? extOf(d.file.name) : "";
  const canEditKind = d?.kind === "doc" || d?.kind === "sheet";

  // ── Загрузка ─────────────────────────────────────────────────────────
  const load = useCallback(async (reloadContent = true) => {
    try {
      const o = await api.open(fileId);
      setD(o); setComments(o.comments);
      if (!reloadContent || !o.kind) return o;
      let value: JSONContent | string | FsSheet[];
      if (o.body) value = await (await fetch(o.body.url)).json();
      else if (o.kind === "sheet") {
        const io = await import("../../../components/editor/sheetIO");
        value = extOf(o.file.name) === "csv" ? io.csvToSheets(await (await fetch(o.url)).text()) : await io.xlsxToSheets(await (await fetch(o.url)).arrayBuffer());
      }
      else if (extOf(o.file.name) === "docx") {
        const { docxToHtml } = await import("../../../components/editor/docxIO");
        const r = await docxToHtml(await (await fetch(o.url)).arrayBuffer());
        value = r.html; setLostImages(r.lostImages);
      }
      else { const { textToHtml } = await import("../../../components/editor/docxIO"); value = textToHtml(await (await fetch(o.url)).text()); }
      setContent({ key: `${o.body?.rev || 0}-${o.file.editedAt || o.file.at}`, value });
      return o;
    } catch (e: any) { setLoadError(e?.message || "Не удалось открыть файл"); return null; }
  }, [api, fileId]);
  useEffect(() => { void load(); }, [load]);

  // ── Правка ───────────────────────────────────────────────────────────
  const sess = useRef("");
  const rev = useRef(0);
  const latest = useRef<Body | null>(null);
  const dirty = useRef(false);
  const versionDirty = useRef(false);
  const lastVersion = useRef(0);
  const chain = useRef<Promise<void>>(Promise.resolve());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const dropEditing = useCallback((why?: string) => {
    if (why) toast.error(why);
    sess.current = ""; dirty.current = false; versionDirty.current = false;
    setMode("view"); setStatus("");
    void load();
  }, [load]);

  const flush = useCallback((withVersion: boolean) => {
    chain.current = chain.current.then(async () => {
      if (!sess.current || !d) return;
      const json = latest.current;
      if (!json || (!dirty.current && !(versionDirty.current && (withVersion || Date.now() - lastVersion.current > VERSION_EVERY)))) return;
      setStatus("saving");
      const hadBody = dirty.current; const hadVersion = versionDirty.current;
      try {
        if (dirty.current) {
          dirty.current = false;
          const u = await api.bodyUrl(d.file.id, sess.current, rev.current);
          await putFile(u.url, new Blob([JSON.stringify(json)], { type: "application/json" }), "application/json");
          rev.current = (await api.bodyCommit(d.file.id, sess.current, u.rev, u.path)).rev;
        }
        if (versionDirty.current && (withVersion || Date.now() - lastVersion.current > VERSION_EVERY)) {
          versionDirty.current = false;
          let blob: Blob;
          if (Array.isArray(json)) {
            const io = await import("../../../components/editor/sheetIO");
            blob = ext === "csv" ? new Blob([io.sheetsToCsv(json)], { type: "text/csv" }) : await io.sheetsToXlsx(json);
          } else {
            const io = await import("../../../components/editor/docxIO");
            blob = ext === "txt" ? new Blob([io.docToText(json)], { type: "text/plain" }) : await io.docToDocx(json);
          }
          const u = await api.versionUrl(d.file.id, sess.current, blob.size);
          await putFile(u.url, blob, u.contentType);
          await api.versionCommit(d.file.id, sess.current, u.path);
          lastVersion.current = Date.now();
        }
        setStatus(dirty.current ? "saving" : "saved");
      } catch (e) {
        if (lostErr(e)) { dropEditing("Правку перехватили или она истекла — открываю заново"); return; }
        dirty.current = dirty.current || hadBody; versionDirty.current = versionDirty.current || hadVersion;
        setStatus("error");
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => flush(false), 5000);
      }
    });
    return chain.current;
  }, [api, d, ext, dropEditing]);

  const onChange = useCallback((json: Body) => {
    if (!sess.current) return;
    latest.current = json; dirty.current = true; versionDirty.current = true; setStatus("saving");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(false), 2000);
  }, [flush]);

  const startEdit = useCallback(async () => {
    if (!d) return;
    if (lostImages && !(await confirmDialog({ title: "В файле есть картинки, которые сайт не показывает", message: `${lostImages} шт. После правки на сайте их не будет в файле (прежняя версия сохранится в истории). Продолжить?`, confirmLabel: "Всё равно править" }))) return;
    const s = newSession();
    try {
      await api.lease(d.file.id, s);
      sess.current = s; rev.current = d.body?.rev || 0; lastVersion.current = Date.now();
      setMode("edit"); setStatus("");
    } catch (e: any) { toast.error(e.message); void load(false); }
  }, [api, d, load, lostImages]);

  const finish = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    await flush(true);
    const s = sess.current; sess.current = "";
    if (s && d) await api.lease(d.file.id, s, true).catch(() => {});
    setMode("view"); setStatus("");
    onChanged?.();
    void load(false);
  }, [api, d, flush, load, onChanged]);

  // Метка правки продлевается, пока открыт редактор.
  useEffect(() => {
    if (mode !== "edit" || !d) return;
    const iv = setInterval(() => { if (sess.current) api.lease(d.file.id, sess.current).catch(e => { if ((e as ApiError).status === 409) dropEditing((e as Error).message); }); }, 30_000);
    const warn = (e: BeforeUnloadEvent) => { if (dirty.current || versionDirty.current) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", warn);
    return () => { clearInterval(iv); window.removeEventListener("beforeunload", warn); };
  }, [mode, d, api, dropEditing]);

  // Открыли сразу «Редактировать» (из списка файлов).
  const autoStarted = useRef(false);
  useEffect(() => { if (startEditing && d && content && !autoStarted.current && d.rights.edit && canEditKind && !d.editing) { autoStarted.current = true; void startEdit(); } }, [startEditing, d, content, canEditKind, startEdit]);

  // Пока правит другой — обновляем раз в 10 с; комментарии — раз в 20 с.
  useEffect(() => {
    if (mode === "edit" || !d) return;
    const iv = setInterval(async () => {
      try {
        const o = await api.open(fileId);
        setComments(o.comments);
        const changed = (o.body?.rev || 0) !== (d.body?.rev || 0) || o.file.editedAt !== d.file.editedAt;
        if (changed) void load(); else setD(o);
      } catch { /* попробуем позже */ }
    }, d.editing ? 10_000 : 20_000);
    return () => clearInterval(iv);
  }, [mode, d, api, fileId, load]);

  const close = async () => { if (mode === "edit") await finish(); onClose(); };
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !modal && mode === "view") onClose(); };
    window.addEventListener("keydown", esc); return () => window.removeEventListener("keydown", esc);
  }, [modal, mode, onClose]);

  // ── Комментарии ──────────────────────────────────────────────────────
  const addComment = async (anchor: CommentAnchor | null, type: CommentType, text: string) => {
    try { const { comment } = await api.addComment(fileId, { anchor, type, text }); setComments(c => [...c, comment]); setActive(comment.id); setPanel(true); return true; }
    catch (e: any) { toast.error(e.message); return false; }
  };
  const swap = (c: DocComment) => setComments(list => list.map(x => (x.id === c.id ? c : x)));
  const marked = useMemo(() => comments.map(c => ({ id: c.id, anchor: c.anchor, type: c.type, resolved: c.resolved })), [comments]);

  const download = async () => {
    if (mode === "edit") await flush(true);
    try { const { url } = await api.fileUrl(fileId, true); window.location.href = url; } catch (e: any) { toast.error(e.message); }
  };

  if (loadError) return <Shell onClose={onClose}><div className="flex flex-1 items-center justify-center p-6 text-sm text-[var(--text-muted)]">{loadError}</div></Shell>;
  if (!d) return <Shell onClose={onClose}><div className="flex flex-1 items-center justify-center"><Spinner /></div></Shell>;

  const other = d.editing && d.editing.uid !== d.me.uid ? d.editing : null;
  const openCount = comments.filter(c => !c.resolved).length;

  const body = (() => {
    if (d.kind === "sheet") {
      if (!content || !Array.isArray(content.value)) return <div className="flex flex-1 items-center justify-center py-20"><Spinner /></div>;
      return (
        <Suspense fallback={<div className="flex flex-1 items-center justify-center py-20"><Spinner /></div>}>
          <SheetEditor key={content.key} initial={content.value} editable={mode === "edit"} onChange={onChange}
            comments={marked} active={active} onActivate={id => { setActive(id); if (id) setPanel(true); }}
            onComment={d.rights.comment ? (a, t, x) => addComment(a, t, x) : undefined} />
        </Suspense>
      );
    }
    if (d.kind === "doc") {
      if (!content) return <div className="flex flex-1 items-center justify-center py-20"><Spinner /></div>;
      return (
        <Suspense fallback={<div className="flex flex-1 items-center justify-center py-20"><Spinner /></div>}>
          <RichEditor key={content.key} initial={content.value as JSONContent | string} editable={mode === "edit"} onChange={onChange}
            comments={marked} active={active} onActivate={id => { setActive(id); if (id) setPanel(true); }} onLost={setLost}
            onComment={d.rights.comment ? (a, t, x) => addComment(a, t, x) : undefined} />
        </Suspense>
      );
    }
    if (ext === "pdf") return <iframe title={d.file.name} src={d.url} className="h-full min-h-[70vh] w-full flex-1 border-0 bg-white" />;
    if (d.file.type.startsWith("image/")) return <div className="flex flex-1 items-center justify-center p-4"><img src={d.url} alt={d.file.name} className="max-h-[80vh] max-w-full rounded-lg shadow" /></div>;
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <div className="w-full max-w-sm rounded-2xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-6 text-center">
          <FileText className="mx-auto h-10 w-10 text-[var(--text-muted)]" />
          <div className="mt-3 break-words font-medium text-[var(--text-main)]">{d.file.name}</div>
          <div className="mt-1 text-xs text-[var(--text-muted)]">{fmtSize(d.file.size)}</div>
          <Button className="mt-4" variant="primary" icon={<Download className="h-4 w-4" />} onClick={() => void download()}>Скачать</Button>
        </div>
      </div>
    );
  })();

  return (
    <Shell onClose={() => void close()} header={
      <>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold text-[var(--text-main)]">{d.file.name}</div>
          <div className="truncate text-xs text-[var(--text-muted)]">
            {d.folderName} · {d.file.uploadedBy.name}, {fmt(d.file.at)}{d.file.editedBy ? ` · изменил(а) ${d.file.editedBy.name}, ${fmt(d.file.editedAt!)}` : ""}
          </div>
        </div>
        {mode === "edit" && <span className={`hidden shrink-0 text-xs sm:inline ${status === "error" ? "text-rose-600" : "text-[var(--text-muted)]"}`}>{status === "saving" ? "Сохранение…" : status === "saved" ? "Сохранено" : status === "error" ? "Не сохранилось — повторяю" : ""}</span>}
        {other && <span className="hidden shrink-0 rounded-full bg-amber-100 px-2.5 py-1 text-xs font-medium text-amber-800 sm:inline">Редактирует {other.name}</span>}
        {d.versions.length > 0 && <Button size="sm" variant="ghost" icon={<History className="h-4 w-4" />} onClick={() => setModal("versions")}><span className="hidden md:inline">Версии</span></Button>}
        {d.rights.share && canEditKind && <Button size="sm" variant="ghost" icon={<Shield className="h-4 w-4" />} onClick={() => setModal("share")}><span className="hidden md:inline">Доступ</span></Button>}
        <Button size="sm" variant="ghost" icon={<Download className="h-4 w-4" />} onClick={() => void download()}><span className="hidden md:inline">Скачать</span></Button>
        <Button size="sm" variant="ghost" className="lg:hidden" icon={<MessageSquare className="h-4 w-4" />} onClick={() => setPanel(v => !v)}>{openCount || ""}</Button>
      </>
    }>
      <div className="flex min-h-0 flex-1">
        <div className={`min-w-0 flex-1 bg-[var(--bg-app)] ${d.kind === "sheet" ? "flex flex-col overflow-hidden" : "overflow-y-auto"}`}>{body}</div>
        <aside className={`${panel ? "fixed inset-x-0 bottom-0 z-40 h-[65vh] rounded-t-2xl shadow-2xl" : "hidden"} border-l border-[var(--border-color)] bg-[var(--bg-surface)] lg:static lg:block lg:h-auto lg:w-[340px] lg:rounded-none lg:shadow-none`}>
          {panel && <button type="button" onClick={() => setPanel(false)} aria-label="Скрыть" className="absolute right-2 top-2 rounded-lg p-1 text-[var(--text-muted)] lg:hidden"><X className="h-4 w-4" /></button>}
          <CommentsPanel comments={comments} active={active} onActivate={setActive} meUid={d.me.uid} canModerate={d.rights.share} canComment={d.rights.comment} lost={lost}
            hint={d.kind === "doc" ? undefined : d.kind === "sheet" ? "Выберите ячейку, чтобы оставить комментарий" : "Комментарии ко всему файлу"}
            onFileComment={(t, x) => addComment(null, t, x)}
            onReply={async (id, text) => { try { swap((await api.reply(id, text)).comment); return true; } catch (e: any) { toast.error(e.message); return false; } }}
            onResolve={async (id, r) => { try { swap((await api.resolve(id, r)).comment); } catch (e: any) { toast.error(e.message); } }}
            onDelete={async id => {
              if (!(await confirmDialog({ title: "Удалить комментарий?", confirmLabel: "Удалить", danger: true }))) return;
              try { await api.deleteComment(id); setComments(c => c.filter(x => x.id !== id)); } catch (e: any) { toast.error(e.message); }
            }} />
        </aside>
      </div>

      {canEditKind && d.rights.edit && (
        <div className="pointer-events-none fixed bottom-5 right-5 z-40 lg:right-[360px]">
          {mode === "view" ? (
            <button type="button" disabled={!!other || !content} onClick={() => void startEdit()} title={other ? `Сейчас редактирует ${other.name}` : undefined}
              className="pointer-events-auto inline-flex items-center gap-2 rounded-full bg-[var(--accent)] px-5 py-3 text-sm font-semibold text-white shadow-xl transition hover:brightness-110 disabled:opacity-60">
              <Pencil className="h-4 w-4" />{other ? `Редактирует ${other.name.split(" ")[0]}` : "Редактировать"}
            </button>
          ) : (
            <button type="button" onClick={() => void finish()}
              className="pointer-events-auto inline-flex items-center gap-2 rounded-full bg-emerald-600 px-5 py-3 text-sm font-semibold text-white shadow-xl transition hover:brightness-110">
              {status === "saving" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}Готово
            </button>
          )}
        </div>
      )}

      {modal === "share" && <ShareModal api={api} d={d} onClose={() => setModal(null)} onSaved={editors => setD({ ...d, editors })} />}
      {modal === "versions" && <VersionsModal api={api} d={d} canRestore={d.rights.edit && !other && mode === "view"} onClose={() => setModal(null)} onRestored={() => { setModal(null); onChanged?.(); void load(); }} />}
    </Shell>
  );
}

function Shell({ onClose, header, children }: { onClose: () => void; header?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-[var(--bg-app)]">
      <div className="flex items-center gap-2 border-b border-[var(--border-color)] bg-[var(--bg-surface)] px-2 py-2 sm:px-3">
        <Button size="sm" variant="ghost" icon={<ArrowLeft className="h-4 w-4" />} onClick={onClose}><span className="hidden sm:inline">Назад</span></Button>
        {header}
      </div>
      {children}
    </div>
  );
}

function ShareModal({ api, d, onClose, onSaved }: { api: DocsApi; d: OpenFile; onClose: () => void; onSaved: (e: OpenFile["editors"]) => void }) {
  const [pick, setPick] = useState(() => new Set(d.editors.map(e => e.uid)));
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const staff = (d.staff || []).filter(s => !q.trim() || s.name.toLowerCase().includes(q.trim().toLowerCase()));
  const save = async () => {
    setBusy(true);
    try { const r = await api.setEditors(d.file.id, [...pick]); onSaved(r.editors); toast.success("Доступ сохранён"); onClose(); }
    catch (e: any) { toast.error(e.message); } finally { setBusy(false); }
  };
  return (
    <Modal title="Кто может редактировать" onClose={() => !busy && onClose()}>
      <div className="space-y-3">
        <div className="text-xs text-[var(--text-muted)]">Всегда: {d.file.uploadedBy.name} и управляющие папкой. Комментировать могут все, кто видит файл.</div>
        <input className={input} value={q} onChange={e => setQ(e.target.value)} placeholder="Поиск по имени" />
        <div className="max-h-72 space-y-0.5 overflow-y-auto">
          {staff.map(s => (
            <label key={s.uid} className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-[var(--bg-surface-hover)]">
              <input type="checkbox" checked={pick.has(s.uid)} onChange={e => setPick(p => { const n = new Set(p); if (e.target.checked) n.add(s.uid); else n.delete(s.uid); return n; })} />
              <span className="min-w-0 flex-1 truncate text-[var(--text-main)]">{s.name}</span>
              {s.positionName && <span className="shrink-0 text-xs text-[var(--text-muted)]">{s.positionName}</span>}
            </label>
          ))}
        </div>
        <div className="flex justify-end gap-2 border-t border-[var(--border-color)] pt-3">
          <Button onClick={onClose} disabled={busy}>Отмена</Button>
          <Button variant="primary" loading={busy} onClick={() => void save()}>Сохранить</Button>
        </div>
      </div>
    </Modal>
  );
}

function VersionsModal({ api, d, canRestore, onClose, onRestored }: { api: DocsApi; d: OpenFile; canRestore: boolean; onClose: () => void; onRestored: () => void }) {
  const [busy, setBusy] = useState<number | null>(null);
  const openV = async (i: number) => {
    const w = window.open("about:blank", "_blank");
    try { const { url } = await api.versionLink(d.file.id, i, !/pdf|image/.test(d.file.type)); if (w) w.location.href = url; } catch (e: any) { w?.close(); toast.error(e.message); }
  };
  const restore = async (i: number) => {
    if (!(await confirmDialog({ title: "Вернуть эту версию?", message: "Текущая сохранится в истории.", confirmLabel: "Вернуть" }))) return;
    setBusy(i);
    try { await api.restoreVersion(d.file.id, i); toast.success("Версия возвращена"); onRestored(); } catch (e: any) { toast.error(e.message); } finally { setBusy(null); }
  };
  return (
    <Modal title="История версий" onClose={onClose}>
      <div className="divide-y divide-[var(--border-color)] text-sm">
        <div className="flex items-center gap-2 py-2"><span className="flex-1 font-medium text-[var(--text-main)]">Текущая</span><span className="text-xs text-[var(--text-muted)]">{(d.file.editedBy || d.file.uploadedBy).name} · {fmt(d.file.editedAt || d.file.at)}</span></div>
        {d.versions.map(v => (
          <div key={v.i} className="flex items-center gap-2 py-2">
            <span className="min-w-0 flex-1 truncate text-[var(--text-main)]">{v.by.name} · {fmt(v.at)}<span className="ml-1 text-xs text-[var(--text-muted)]">{fmtSize(v.size)}</span></span>
            <Button size="sm" variant="ghost" onClick={() => void openV(v.i)}>Открыть</Button>
            {canRestore && <Button size="sm" loading={busy === v.i} onClick={() => void restore(v.i)}>Вернуть</Button>}
          </div>
        ))}
      </div>
    </Modal>
  );
}
