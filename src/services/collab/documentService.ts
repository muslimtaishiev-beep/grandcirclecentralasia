import { db } from '../../lib/firebase';
import { collection, doc, query, where, onSnapshot, setDoc, updateDoc, deleteDoc, runTransaction } from 'firebase/firestore';
import { WorkspaceDocument, DocBlock, DocAccessLevel, UserDocRole } from '../../types/collab';
import { generateShortId } from '../../lib/utils';

// Helper to remove 'undefined' values which cause Firestore write errors
function sanitizeData(obj: any): any {
  if (obj === null || obj === undefined) return null;
  if (Array.isArray(obj)) return obj.map(sanitizeData);
  if (typeof obj === 'object') {
    const cleaned: any = {};
    for (const key of Object.keys(obj)) {
      const val = obj[key];
      cleaned[key] = val === undefined ? null : sanitizeData(val);
    }
    return cleaned;
  }
  return obj;
}

class DocumentService {
  /**
   * Документы, которые сотрудник вправе видеть.
   *
   * Правила базы отдают документ только по его доступу (accessLevel,
   * permissionsMap), поэтому запрос «всё подряд» разрешён лишь тому, кто
   * видит всё. Остальным — три запроса: общие документы, свои и те, куда
   * его добавили по имени.
   */
  subscribeToList(
    tenantId: string,
    staffId: string,
    isFullAdmin: boolean,
    onUpdate: (docs: WorkspaceDocument[]) => void
  ) {
    const col = collection(db, 'tenants', tenantId, 'workspace_documents');
    const onErr = (err: unknown) => console.warn("Docs list notice:", err);
    const read = (snap: { docs: { id: string; data: () => unknown }[] }) =>
      snap.docs.map(d => ({ ...(d.data() as object), id: d.id } as WorkspaceDocument));

    if (isFullAdmin) {
      return onSnapshot(query(col), snap => onUpdate(read(snap)), onErr);
    }

    const parts: (WorkspaceDocument[] | null)[] = [null, null, null];
    const emit = () => {
      if (parts.some(p => p === null)) return;
      const byId = new Map<string, WorkspaceDocument>();
      for (const d of parts.flat() as WorkspaceDocument[]) byId.set(d.id, d);
      onUpdate([...byId.values()]);
    };
    const listen = (i: number, q: ReturnType<typeof query>) =>
      onSnapshot(q, snap => { parts[i] = read(snap); emit(); }, err => { parts[i] = []; emit(); onErr(err); });

    const unsubs = [
      listen(0, query(col, where('accessLevel', 'in', ['company_view', 'company_edit']))),
      listen(1, query(col, where('authorStaffId', '==', staffId))),
      listen(2, query(col, where('accessLevel', '==', 'specific_users'), where(`permissionsMap.${staffId}`, 'in', ['editor', 'commenter', 'viewer']))),
    ];
    return () => unsubs.forEach(u => u());
  }

  subscribeToDocument(tenantId: string, docId: string, onUpdate: (doc: WorkspaceDocument | null) => void) {
    const ref = doc(db, 'tenants', tenantId, 'workspace_documents', docId);
    return onSnapshot(ref, (snap) => {
      if (snap.exists()) {
        onUpdate({ ...snap.data(), id: snap.id } as WorkspaceDocument);
      } else {
        onUpdate(null);
      }
    });
  }

  async createDocument(tenantId: string, authorStaffId: string, authorName: string = 'Сотрудник', title: string = 'Новый документ') {
    const ref = doc(collection(db, 'tenants', tenantId, 'workspace_documents'));
    const initialBlocks: DocBlock[] = [
      { id: generateShortId(), type: 'heading_1', content: title },
      { id: generateShortId(), type: 'paragraph', content: '' }
    ];

    const newDoc: WorkspaceDocument = {
      id: ref.id,
      tenantId,
      title,
      authorStaffId,
      authorName,
      lastEditedByStaffId: authorStaffId,
      blocks: initialBlocks,
      isLocked: false,
      accessLevel: 'private',
      permissionsMap: { [authorStaffId]: 'editor' },
      tags: [],
      createdAt: Date.now(),
      updatedAt: Date.now()
    };

    await setDoc(ref, sanitizeData(newDoc));
    return ref.id;
  }

  async updateBlocks(tenantId: string, docId: string, blocks: DocBlock[], staffId: string) {
    const ref = doc(db, 'tenants', tenantId, 'workspace_documents', docId);
    await updateDoc(ref, sanitizeData({
      blocks,
      lastEditedByStaffId: staffId,
      updatedAt: Date.now()
    }));
  }

  /**
   * Взять / продлить / отдать правку документа. Правит один человек:
   * чужая живая метка — отказ с именем.
   */
  async lease(tenantId: string, docId: string, me: { uid: string; name: string }, session: string, release = false): Promise<{ ok: true; until: number } | { ok: false; holder: string }> {
    const ref = doc(db, 'tenants', tenantId, 'workspace_documents', docId);
    return runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists()) throw Object.assign(new Error('Документ удалён'), { code: 'not-found' });
      const e = (snap.data() as WorkspaceDocument).editing;
      const now = Date.now();
      if (release) {
        if (e && e.uid === me.uid && e.session === session) tx.update(ref, { editing: null });
        return { ok: true as const, until: 0 };
      }
      if (e && e.until > now && e.uid !== me.uid) return { ok: false as const, holder: e.name };
      const until = now + 90_000;
      tx.update(ref, { editing: { uid: me.uid, name: me.name, until, session } });
      return { ok: true as const, until };
    });
  }

  /** Сохранить содержимое редактора — только своим сеансом правки. */
  async saveContent(tenantId: string, docId: string, content: unknown, text: string, staffId: string, session: string) {
    const ref = doc(db, 'tenants', tenantId, 'workspace_documents', docId);
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists()) throw Object.assign(new Error('Документ удалён'), { code: 'not-found' });
      const e = (snap.data() as WorkspaceDocument).editing;
      if (!e || e.uid !== staffId || e.session !== session) throw Object.assign(new Error('Правку перехватили'), { code: 'lease-lost' });
      tx.update(ref, sanitizeData({ content, contentText: text.slice(0, 20_000), lastEditedByStaffId: staffId, updatedAt: Date.now(), editing: { ...e, until: Date.now() + 90_000 } }));
    });
  }

  async updateTitle(tenantId: string, docId: string, title: string, staffId: string) {
    const ref = doc(db, 'tenants', tenantId, 'workspace_documents', docId);
    await updateDoc(ref, sanitizeData({
      title,
      lastEditedByStaffId: staffId,
      updatedAt: Date.now()
    }));
  }

  async updateAccessControl(
    tenantId: string, 
    docId: string, 
    accessLevel: DocAccessLevel, 
    permissionsMap: Record<string, UserDocRole>,
    staffId: string
  ) {
    const ref = doc(db, 'tenants', tenantId, 'workspace_documents', docId);
    await updateDoc(ref, sanitizeData({
      accessLevel,
      permissionsMap,
      lastEditedByStaffId: staffId,
      updatedAt: Date.now()
    }));
  }

  async deleteDocument(tenantId: string, docId: string) {
    const ref = doc(db, 'tenants', tenantId, 'workspace_documents', docId);
    await deleteDoc(ref);
  }
}

export const documentService = new DocumentService();
