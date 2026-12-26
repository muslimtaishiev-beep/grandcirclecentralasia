import React, { useEffect, useState } from "react";
import { Download } from "lucide-react";
import { Button, confirmDialog, EmptyState, Spinner, Table, toast } from "../../../components/ui";
import type { Exam } from "../../../shared/examRun";
import type { Api } from "./examApi";

interface HistoryRow { id: string; action: string; detail: string; attemptId: string | null; at: number; by: { uid: string; name: string } }
interface VersionRow { id: string; at: number; by: string; title: string; sections: number; minutes: number }

/** История экзамена и его работ; прежние версии настроек с возвратом; экзамен файлом. */
export default function HistoryTab({ api, exam, canEdit, onRestored }: { api: Api; exam: Exam; canEdit: boolean; onRestored: () => void }) {
  const [rows, setRows] = useState<HistoryRow[] | null>(null);
  const [versions, setVersions] = useState<VersionRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false); const [all, setAll] = useState(false);
  useEffect(() => {
    api(`/exams/${exam.id}/history`).then(j => setRows(j.rows)).catch(e => setError(e.message));
    api(`/exams/${exam.id}/versions`).then(j => setVersions(j.rows)).catch(() => {});
  }, [api, exam.id, exam.updatedAt]);
  const restore = async (v: VersionRow) => {
    if (!(await confirmDialog({ title: `Вернуть настройки от ${new Date(v.at).toLocaleString("ru-RU")}?`, message: "Нынешние настройки сохранятся отдельной версией. Начатые работы не изменятся.", confirmLabel: "Вернуть" }))) return;
    setBusy(true);
    try { await api(`/exams/${exam.id}/versions/${v.id}/restore`, { method: "POST" }); toast.success("Настройки возвращены"); onRestored(); }
    catch (e: any) { toast.error(e.message); } finally { setBusy(false); }
  };
  const download = async () => {
    setBusy(true);
    try {
      const { file } = await api(`/exams/${exam.id}/export`);
      const url = URL.createObjectURL(new Blob([JSON.stringify(file)], { type: "application/json" }));
      const a = document.createElement("a"); a.href = url; a.download = `${exam.title.replace(/[\\/:*?"<>|]/g, " ")} — экзамен.json`; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (e: any) { toast.error(e.message); } finally { setBusy(false); }
  };
  if (error) return <div className="text-sm text-rose-600">{error}</div>;
  if (!rows) return <div className="py-12 flex justify-center"><Spinner /></div>;
  return (
    <div className="space-y-6">
      {(versions.length > 0 || canEdit) && (
        <section className="space-y-2">
          <div className="flex items-center gap-3"><h3 className="font-semibold text-[var(--text-main)] mr-auto">Версии настроек</h3>{canEdit && <Button size="sm" disabled={busy} icon={<Download className="w-3.5 h-3.5" />} onClick={download} title="Настройки, вопросы и ключи одним файлом">Скачать экзамен</Button>}</div>
          {!versions.length ? <p className="text-sm text-[var(--text-muted)]">Прежних версий нет</p> : (
            <Table minWidth={560}>
              <thead><tr><th>Когда</th><th>Кто</th><th>Экзамен</th><th></th></tr></thead>
              <tbody>{versions.slice(0, all ? undefined : 5).map(v => (
                <tr key={v.id}><td className="whitespace-nowrap text-xs text-[var(--text-muted)]">{new Date(v.at).toLocaleString("ru-RU")}</td><td className="text-xs">{v.by || "—"}</td><td>{v.title}<span className="text-xs text-[var(--text-muted)]"> · разделов {v.sections} · {v.minutes} мин</span></td><td className="text-right">{canEdit && !exam.archived && <Button size="sm" disabled={busy} onClick={() => void restore(v)}>Вернуть</Button>}</td></tr>
              ))}</tbody>
            </Table>
          )}
          {versions.length > 5 && <button className="text-xs text-[var(--accent)] hover:underline" onClick={() => setAll(x => !x)}>{all ? "Свернуть" : `Все версии: ${versions.length}`}</button>}
        </section>
      )}
      <section className="space-y-2">
        <h3 className="font-semibold text-[var(--text-main)]">Действия</h3>
        {!rows.length ? <EmptyState title="Записей пока нет" /> : (
          <Table minWidth={560}>
            <thead><tr><th>Когда</th><th>Кто</th><th>Действие</th><th>Подробности</th></tr></thead>
            <tbody>
              {rows.map(r => (
                <tr key={r.id}>
                  <td className="whitespace-nowrap text-xs text-[var(--text-muted)]">{new Date(r.at).toLocaleString("ru-RU")}</td>
                  <td className="text-xs">{r.by?.name || "—"}</td>
                  <td className="font-medium">{r.action}{r.attemptId ? <span className="text-[var(--text-muted)] font-normal"> · работа</span> : ""}</td>
                  <td className="text-xs text-[var(--text-muted)]">{r.detail}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </section>
    </div>
  );
}
