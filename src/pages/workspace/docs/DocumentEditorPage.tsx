import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useOutletContext, useParams, useSearchParams } from 'react-router-dom';
import type { Editor, JSONContent } from '@tiptap/core';
import { Check, Loader2, Lock, MessageSquare, Pencil, X } from 'lucide-react';
import { resolveLegalProfile } from '../../../shared/legal';
import { useAuth } from '../../../contexts/AuthContext';
import { documentService } from '../../../services/collab/documentService';
import { blocksToHtml } from '../../../services/collab/blocksHtml';
import { useWorkspaceAccess } from '../../../hooks/collab/useWorkspaceAccess';
import { apiCall, del, post } from '../../../lib/eduApi';
import { Spinner, confirmDialog, toast } from '../../../components/ui';
import CommentsPanel from '../../../components/editor/CommentsPanel';
import type { CommentAnchor, CommentType, DocComment } from '../../../shared/docComments';
import type { DocAccessLevel, UserDocRole, WorkspaceDocument } from '../../../types/collab';
import DocEditorToolbar from './components/DocEditorToolbar';

const RichEditor = lazy(() => import('../../../components/editor/RichEditor'));

/**
 * Документ раздела «Документы» — в том же редакторе, что и файлы «Документов
 * школы»: просмотр с комментариями, «Редактировать» внизу справа (правит
 * один человек), шаблоны, печать и подпись организации, Word и PDF.
 * Старые документы (блоки) открываются переведёнными — при первой правке
 * сохраняются уже в новом виде.
 */
const newSession = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('');
const MAX_DOC = 900_000; // документ в базе — до 1 МБ
type Status = '' | 'saving' | 'saved' | 'error';

function plainText(json: JSONContent): string {
  const out: string[] = [];
  const line = (n: JSONContent): string => (n.content || []).map(c => (c.type === 'text' ? c.text || '' : c.type === 'hardBreak' ? ' ' : line(c))).join('');
  const walk = (ns?: JSONContent[]) => (ns || []).forEach(n => { if (n.type === 'paragraph' || n.type === 'heading') out.push(line(n)); else walk(n.content); });
  walk(json.content);
  return out.join('\n');
}

export default function DocumentEditorPage() {
  const { activeTenant } = useOutletContext<{ activeTenant: any }>();
  const t = String(activeTenant?.id || '');
  const { id: docId } = useParams();
  const [params] = useSearchParams();
  const { user } = useAuth();
  const navigate = useNavigate();
  const access = useWorkspaceAccess(t);
  const [doc, setDoc] = useState<WorkspaceDocument | null | undefined>(undefined);
  const [mode, setMode] = useState<'view' | 'edit'>('view');
  const [status, setStatus] = useState<Status>('');
  const [zoom, setZoom] = useState(100);
  const [comments, setComments] = useState<DocComment[]>([]);
  const [active, setActive] = useState<string | null>(params.get('c'));
  const [lost, setLost] = useState<Set<string>>(new Set());
  const [panel, setPanel] = useState(false);
  const editor = useRef<Editor | null>(null);
  const [text, setText] = useState('');

  // /docs/new — создать документ и открыть его сразу в правке.
  useEffect(() => {
    if (docId !== 'new' || !t || !user) return;
    let alive = true;
    documentService.createDocument(t, user.uid, user.displayName || user.email?.split('@')[0] || 'Сотрудник')
      .then(id => { if (alive) navigate(`/workspace/${t}/docs/${id}?edit=1`, { replace: true }); })
      .catch(() => { toast.error('Не удалось создать документ'); if (alive) navigate(`/workspace/${t}/docs`, { replace: true }); });
    return () => { alive = false; };
  }, [docId, t, user?.uid]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!t || !docId || docId === 'new') return;
    return documentService.subscribeToDocument(t, docId, d => setDoc(d));
  }, [t, docId]);

  const loadComments = useCallback(async () => {
    if (!t || !docId || docId === 'new') return;
    try { setComments((await apiCall<{ comments: DocComment[] }>(`/api/doc-comments/${t}/doc/${docId}`)).comments); } catch { /* нет доступа — без комментариев */ }
  }, [t, docId]);
  useEffect(() => { void loadComments(); const iv = setInterval(() => void loadComments(), 20_000); return () => clearInterval(iv); }, [loadComments]);

  // Права — как в правилах базы.
  const role = useMemo<'editor' | 'viewer' | 'none'>(() => {
    if (!doc || !user) return 'none';
    if (doc.authorStaffId === user.uid || access.can('team:manage')) return 'editor';
    if (doc.accessLevel === 'company_edit') return 'editor';
    if (doc.accessLevel === 'company_view') return 'viewer';
    if (doc.accessLevel === 'specific_users' && doc.permissionsMap?.[user.uid]) return doc.permissionsMap[user.uid] === 'editor' ? 'editor' : 'viewer';
    return 'none';
  }, [doc, user, access]);
  const isAuthor = !!doc && !!user && doc.authorStaffId === user.uid;
  const isFullAdmin = access.can('team:manage');
  const me = useMemo(() => (user ? { uid: user.uid, name: user.displayName || user.email?.split('@')[0] || 'Сотрудник' } : null), [user]);

  // Содержимое для редактора: новое (JSON) или переведённое из блоков.
  // Пока я правлю — своё не перечитываем; в просмотре — обновляется за другими.
  const [shown, setShown] = useState<{ key: string; value: JSONContent | string } | null>(null);
  useEffect(() => {
    if (!doc || mode === 'edit') return;
    const value = doc.content ? (doc.content as JSONContent) : blocksToHtml(doc.blocks || []);
    setShown(prev => (prev && prev.key === `${doc.id}-${doc.updatedAt}` ? prev : { key: `${doc.id}-${doc.updatedAt}`, value }));
  }, [doc, mode]);

  // ── Правка ──
  const sess = useRef('');
  const latest = useRef<JSONContent | null>(null);
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chain = useRef<Promise<void>>(Promise.resolve());

  const flush = useCallback(() => {
    chain.current = chain.current.then(async () => {
      if (!sess.current || !dirty.current || !latest.current || !me) return;
      const json = latest.current; dirty.current = false;
      if (JSON.stringify(json).length > MAX_DOC) { setStatus('error'); toast.error('Документ слишком большой — уменьшите или уберите картинки'); return; }
      setStatus('saving');
      try { await documentService.saveContent(t, docId!, json, plainText(json), me.uid, sess.current); setStatus(dirty.current ? 'saving' : 'saved'); }
      catch (e: any) {
        if (e?.code === 'lease-lost') { toast.error('Правку перехватили или она истекла'); sess.current = ''; setMode('view'); setStatus(''); return; }
        dirty.current = true; setStatus('error');
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => void flush(), 5000);
      }
    });
    return chain.current;
  }, [t, docId, me]);

  const onChange = useCallback((json: JSONContent) => {
    setText(plainText(json));
    if (!sess.current) return;
    latest.current = json; dirty.current = true; setStatus('saving');
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), 1500);
  }, [flush]);

  const startEdit = useCallback(async () => {
    if (!doc || !me) return false;
    const s = newSession();
    try {
      const r = await documentService.lease(t, doc.id, me, s);
      if ("holder" in r) { toast.error(`Сейчас редактирует ${r.holder}`); return false; }
      sess.current = s; setMode('edit'); setStatus('');
      return true;
    } catch (e: any) { toast.error(e?.code === 'permission-denied' ? 'Этот документ вам можно только читать' : 'Не получилось начать правку'); return false; }
  }, [doc, me, t]);

  const finish = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    await flush();
    const s = sess.current; sess.current = '';
    if (s && doc && me) await documentService.lease(t, doc.id, me, s, true).catch(() => {});
    setMode('view'); setStatus('');
  }, [flush, doc, me, t]);

  useEffect(() => {
    if (mode !== 'edit' || !doc || !me) return;
    const iv = setInterval(() => { if (sess.current) documentService.lease(t, doc.id, me, sess.current).then(r => { if ("holder" in r) { toast.error(`Правку забрал(а) ${r.holder}`); sess.current = ''; setMode('view'); } }).catch(() => {}); }, 30_000);
    const warn = (e: BeforeUnloadEvent) => { if (dirty.current) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', warn);
    return () => { clearInterval(iv); window.removeEventListener('beforeunload', warn); };
  }, [mode, doc?.id, me?.uid, t]); // eslint-disable-line react-hooks/exhaustive-deps

  // Новый документ открывается сразу в правке.
  const autoStarted = useRef(false);
  useEffect(() => { if (params.get('edit') === '1' && doc && role === 'editor' && !autoStarted.current) { autoStarted.current = true; void startEdit(); } }, [params, doc, role, startEdit]);

  // Уходим со страницы в правке — отдаём её.
  const finishRef = useRef(finish); finishRef.current = finish;
  useEffect(() => () => { if (sess.current) void finishRef.current(); }, []);

  // ── Действия ──
  const insertImage = async (src: string) => {
    if (mode !== 'edit' && !(await startEdit())) return;
    setTimeout(() => editor.current?.chain().focus().setImage({ src }).run(), 50);
  };
  const loadTemplate = async (html: string) => {
    if (mode !== 'edit' && !(await startEdit())) return;
    setTimeout(() => editor.current?.commands.setContent(html, { emitUpdate: true }), 50);
  };
  const exportAs = async (format: 'pdf' | 'markdown' | 'docx' = 'pdf') => {
    if (!doc) return;
    const json = editor.current?.getJSON();
    if (format === 'pdf') { window.print(); return; }
    let blob: Blob;
    if (format === 'docx') { const { docToDocx } = await import('../../../components/editor/docxIO'); blob = await docToDocx(json || { type: 'doc', content: [] }); }
    else blob = new Blob([`# ${doc.title}\n\n${json ? plainText(json) : ''}`], { type: 'text/markdown' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = `${doc.title || 'Документ'}.${format === 'docx' ? 'docx' : 'md'}`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const deleteDoc = async () => {
    if (!doc) return;
    if (!(await confirmDialog({ title: `Удалить документ «${doc.title}»?`, confirmLabel: 'Удалить', danger: true }))) return;
    try {
      await del(`/api/doc-comments/${t}/doc/${doc.id}`).catch(() => {});
      await documentService.deleteDocument(t, doc.id);
      navigate(`/workspace/${t}/docs`);
    } catch (e: any) { toast.error(e?.code === 'permission-denied' ? 'Удалить может автор или администратор' : 'Не удалось удалить'); }
  };
  const updateAccess = async (level: DocAccessLevel, map: Record<string, UserDocRole>) => {
    if (!doc || !user) return;
    try { await documentService.updateAccessControl(t, doc.id, level, map, user.uid); toast.success('Доступ сохранён'); }
    catch (e: any) { toast.error(e?.code === 'permission-denied' ? 'Менять доступ может автор или администратор' : 'Доступ не сохранён'); }
  };

  const addComment = async (anchor: CommentAnchor | null, type: CommentType, body: string) => {
    try { const { comment } = await post<{ comment: DocComment }>(`/api/doc-comments/${t}/doc/${docId}`, { anchor, type, text: body }); setComments(c => [...c, comment]); setActive(comment.id); setPanel(true); return true; }
    catch (e: any) { toast.error(e.message); return false; }
  };
  const swap = (c: DocComment) => setComments(list => list.map(x => (x.id === c.id ? c : x)));
  const marked = useMemo(() => comments.map(c => ({ id: c.id, anchor: c.anchor, type: c.type, resolved: c.resolved })), [comments]);

  if (docId === 'new' || doc === undefined) return <div className="flex h-[60vh] items-center justify-center"><Spinner /></div>;
  if (!doc || role === 'none') {
    return (
      <div className="flex h-[70vh] items-center justify-center p-8">
        <div className="w-full max-w-md space-y-4 rounded-3xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-8 text-center">
          <Lock className="mx-auto h-8 w-8 text-amber-500" />
          <h2 className="text-lg font-bold text-[var(--text-main)]">{doc ? 'Доступ ограничен автором' : 'Документ не найден'}</h2>
          <button onClick={() => navigate(`/workspace/${t}/docs`)} className="w-full rounded-xl bg-[var(--accent)] py-2.5 text-sm font-bold text-white">← К документам</button>
        </div>
      </div>
    );
  }

  const other = doc.editing && doc.editing.until > Date.now() && doc.editing.uid !== user?.uid ? doc.editing : null;
  const moderate = isAuthor || isFullAdmin;
  const openCount = comments.filter(c => !c.resolved).length;

  return (
    <div className="flex h-[calc(100vh-3.5rem)] flex-col overflow-hidden bg-[var(--bg-app)]">
      <DocEditorToolbar
        legal={resolveLegalProfile(activeTenant)} doc={doc} title={doc.title}
        onUpdateTitle={title => user && documentService.updateTitle(t, doc.id, title, user.uid)}
        onBack={() => navigate(`/workspace/${t}/docs`)}
        onExport={f => void exportAs(f)} onDeleteDoc={() => void deleteDoc()}
        canEdit={role === 'editor'} canDelete={moderate}
        onUndo={() => editor.current?.chain().focus().undo().run()} onRedo={() => editor.current?.chain().focus().redo().run()}
        onInsertImage={src => void insertImage(src)} docText={text}
        zoomLevel={zoom} setZoomLevel={setZoom}
        isAuthor={isAuthor} isFullAdmin={isFullAdmin} onUpdateAccess={updateAccess}
        onLoadTemplate={html => void loadTemplate(html)}
        status={
          <>
            {mode === 'edit' && <span className={`hidden text-xs sm:inline ${status === 'error' ? 'text-rose-600' : 'text-slate-500'}`}>{status === 'saving' ? 'Сохранение…' : status === 'saved' ? 'Сохранено' : status === 'error' ? 'Не сохранилось' : ''}</span>}
            {other && <span className="hidden rounded-full bg-amber-100 px-2.5 py-1 text-xs font-medium text-amber-800 sm:inline">Редактирует {other.name}</span>}
            <button type="button" onClick={() => setPanel(v => !v)} className="relative rounded-full p-2 text-slate-600 hover:bg-slate-100 lg:hidden" aria-label="Комментарии"><MessageSquare className="h-4 w-4" />{openCount > 0 && <span className="absolute -right-0.5 -top-0.5 rounded-full bg-[var(--accent)] px-1 text-[10px] text-white">{openCount}</span>}</button>
          </>
        }
      />
      <div className="flex min-h-0 flex-1">
        <div className="min-w-0 flex-1 overflow-y-auto print:overflow-visible">
          <div style={{ zoom: zoom / 100 }}>
            {shown && (
              <Suspense fallback={<div className="flex justify-center py-20"><Spinner /></div>}>
                <RichEditor key={shown.key} initial={shown.value} editable={mode === 'edit'} onChange={onChange}
                  onReady={e => { editor.current = e; setText(plainText(e.getJSON())); }}
                  comments={marked} active={active} onActivate={id => { setActive(id); if (id) setPanel(true); }} onLost={setLost}
                  onComment={(a, ty, x) => addComment(a, ty, x)} />
              </Suspense>
            )}
          </div>
        </div>
        <aside className={`${panel ? 'fixed inset-x-0 bottom-0 z-40 h-[65vh] rounded-t-2xl shadow-2xl' : 'hidden'} border-l border-[var(--border-color)] bg-[var(--bg-surface)] print:hidden lg:static lg:block lg:h-auto lg:w-[340px] lg:rounded-none lg:shadow-none`}>
          {panel && <button type="button" onClick={() => setPanel(false)} aria-label="Скрыть" className="absolute right-2 top-2 rounded-lg p-1 text-[var(--text-muted)] lg:hidden"><X className="h-4 w-4" /></button>}
          <CommentsPanel comments={comments} active={active} onActivate={setActive} meUid={user?.uid || ''} canModerate={moderate} canComment lost={lost}
            onFileComment={(ty, x) => addComment(null, ty, x)}
            onReply={async (id, x) => { try { swap((await post<{ comment: DocComment }>(`/api/doc-comments/${t}/c/${id}/reply`, { text: x })).comment); return true; } catch (e: any) { toast.error(e.message); return false; } }}
            onResolve={async (id, r) => { try { swap((await post<{ comment: DocComment }>(`/api/doc-comments/${t}/c/${id}/resolve`, { resolved: r })).comment); } catch (e: any) { toast.error(e.message); } }}
            onDelete={async id => {
              if (!(await confirmDialog({ title: 'Удалить комментарий?', confirmLabel: 'Удалить', danger: true }))) return;
              try { await del(`/api/doc-comments/${t}/c/${id}`); setComments(c => c.filter(x => x.id !== id)); } catch (e: any) { toast.error(e.message); }
            }} />
        </aside>
      </div>

      {role === 'editor' && (
        <div className="pointer-events-none fixed bottom-5 right-5 z-40 print:hidden lg:right-[360px]">
          {mode === 'view' ? (
            <button type="button" disabled={!!other} onClick={() => void startEdit()} title={other ? `Сейчас редактирует ${other.name}` : undefined}
              className="pointer-events-auto inline-flex items-center gap-2 rounded-full bg-[var(--accent)] px-5 py-3 text-sm font-semibold text-white shadow-xl transition hover:brightness-110 disabled:opacity-60">
              <Pencil className="h-4 w-4" />{other ? `Редактирует ${other.name.split(' ')[0]}` : 'Редактировать'}
            </button>
          ) : (
            <button type="button" onClick={() => void finish()} className="pointer-events-auto inline-flex items-center gap-2 rounded-full bg-emerald-600 px-5 py-3 text-sm font-semibold text-white shadow-xl transition hover:brightness-110">
              {status === 'saving' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}Готово
            </button>
          )}
        </div>
      )}
    </div>
  );
}
