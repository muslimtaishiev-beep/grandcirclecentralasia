import { DECISION_LABEL, REG_PRESETS, examAnalytics, partResults, type Attempt, type Exam } from "../../../shared/examRun";
import { ATTENTION_LABEL } from "../../../shared/examSecurity";
import type { Insights } from "../../../shared/examTelemetry";

/**
 * Результаты экзамена в Excel: строка на ученика, матрица ответов,
 * аналитика по вопросам и темам. exceljs — по нажатию.
 */
type Cell = string | number | null;

const STATUS: Record<Attempt["status"], string> = { in_progress: "Сдаёт", finished: "Сдано", annulled: "Аннулировано" };
const dt = (ms?: number | null) => (ms ? new Date(ms).toLocaleString("ru-RU") : "");

export async function exportExamXlsx(exam: Exam, attempts: Attempt[], ins?: Insights | null) {
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook();
  const add = (name: string, head: string[], rows: Cell[][], widths: number[] = []) => {
    const ws = wb.addWorksheet(name.slice(0, 31), { views: [{ state: "frozen", ySplit: 1, xSplit: name === "Ответы" ? 2 : 0 }] });
    ws.addRow(head);
    for (const r of rows) ws.addRow(r.map(v => (v == null ? "" : v)));
    const h = ws.getRow(1); h.font = { bold: true }; h.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEFF3F8" } };
    head.forEach((t, i) => { ws.getColumn(i + 1).width = widths[i] ?? Math.min(40, Math.max(8, t.length + 2)); });
    if (rows.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: head.length } };
    return ws;
  };
  const s = exam.settings;
  const list = attempts.filter(a => !a.superseded);
  const parts = s.scoring.parts || [];
  // Поля «о себе»: из настроек и все, что встретились в работах (поле могли убрать после сдачи).
  const extraIds = [...new Set([...(s.registration.extra || []).map(f => f.id), ...list.flatMap(a => Object.keys(a.student.extra || {}))])];
  const extraLabel = (id: string) => (s.registration.extra || []).find(f => f.id === id)?.label || REG_PRESETS.find(f => f.id === id)?.label || id;
  const total = !(parts.length && s.scoring.hideTotal);

  add("Результаты", [
    "№ работы", "ФИО", ...(s.registration.phone ? ["Телефон"] : []), ...(s.registration.email ? ["Почта"] : []), ...(s.registration.level ? [s.registration.levelLabel] : []),
    ...extraIds.map(extraLabel), "Поступающий №",
    "Статус", "Начало", "Окончание", "Минут",
    ...parts.flatMap(p => [p.title, `${p.title}, %`]),
    ...(total ? ["Баллы", "Из", "%"] : []),
    ...exam.sections.map(x => `${x.title}, %`),
    ...(total ? [...(s.scoring.marks.enabled ? ["Отметка"] : []), ...(s.scoring.band ? ["Балл 1–5"] : []), ...(s.scoring.scale.length ? ["Уровень"] : [])] : []),
    ...(s.results.groups.length ? ["Группа"] : []), ...(s.results.decisions ? ["Решение", "Комментарий"] : []),
    "Проверка", "Опубликовано", ...(s.proctoring.enabled ? ["Индекс честности", "Грубых нарушений", "Всего нарушений"] : []),
  ], list.map(a => {
    const r = a.result;
    return [
      a.shortId, a.student.name, ...(s.registration.phone ? [a.student.phone] : []), ...(s.registration.email ? [a.student.email] : []), ...(s.registration.level ? [a.student.level] : []),
      ...extraIds.map(id => a.student.extra?.[id] || ""), a.refNo ? String(a.refNo).padStart(4, "0") : "",
      STATUS[a.status], dt(a.startedAt), dt(a.finishedAt), a.finishedAt ? Math.round((a.finishedAt - a.startedAt) / 60000) : null,
      ...(r ? partResults(r.sections, s.scoring).flatMap(p => [p.value, p.percent]) : parts.flatMap(() => [null, null])),
      ...(total ? [r?.earned ?? null, r?.max ?? null, r?.percent ?? null] : []),
      ...exam.sections.map(x => r?.sections.find(y => y.id === x.id)?.percent ?? null),
      ...(total ? [...(s.scoring.marks.enabled ? [r?.mark ?? null] : []), ...(s.scoring.band ? [r?.band ?? null] : []), ...(s.scoring.scale.length ? [r?.scaleLabel ?? ""] : [])] : []),
      ...(s.results.groups.length ? [a.group || ""] : []), ...(s.results.decisions ? [a.decision ? DECISION_LABEL[a.decision.value] : "", a.decision?.comment || ""] : []),
      a.review?.status === "done" ? "проверено" : "", a.published ? "да" : "",
      ...(s.proctoring.enabled ? [a.proctoring?.unavailable ? "нет камеры" : a.proctoring?.honestyIndex ?? "", a.proctoring?.bySeverity?.HIGH ?? 0, a.proctoring?.totalViolations ?? 0] : []),
    ];
  }), [10, 28]);

  // Матрица ответов: столбец на вопрос, в ячейке ответ и отметка.
  const qids: string[] = [];
  for (const a of list) for (const it of a.result?.items || []) if (!qids.includes(it.qid)) qids.push(it.qid);
  qids.sort();
  add("Ответы", ["№ работы", "ФИО", ...qids], list.filter(a => a.result).map(a => {
    const m = new Map(a.result!.items.map(i => [i.qid, i]));
    return [a.shortId, a.student.name, ...qids.map(q => { const i = m.get(q); return i ? `${i.correct ? "✓" : i.earned > 0 ? "½" : "✗"} ${i.answer}`.trim() : null; })];
  }), [10, 28, ...qids.map(() => 16)]);

  const an = examAnalytics(list, s, Object.fromEntries(exam.sections.map(x => [x.id, x.title])));
  add("Вопросы", ["Вопрос", "Раздел", "Тема", "Отвечали", "Верно", "% верных", "Частые неверные ответы"],
    an.questions.map(q => [q.qid, exam.sections.find(x => x.id === q.sectionId)?.title || "", q.topic, q.asked, q.correct, q.percent, q.wrong.map(w => `${w.answer} (${w.count})`).join("; ")]),
    [12, 18, 30, 10, 8, 10, 60]);
  add("Темы", ["Тема", "Ответов", "Средний %"], an.topics.map(t => [t.topic, t.asked, t.avgPercent]), [40, 10, 12]);

  // Время и сравнение работ — только если программа ученика их записала.
  if (ins?.tracked) {
    const sec = (ms: number) => (ms > 0 ? Math.round(ms / 1000) : null), min = (ms: number) => (ms > 0 ? Math.round(ms / 6000) / 10 : null);
    add("Время по вопросам", ["Вопрос", "Медиана, с", "Верно ответившие, с", "Неверно ответившие, с", "Меняли ответ", "На неверный", "На верный", "Отличает сильных (−1…1)"],
      ins.questions.map(q => [q.qid, sec(q.medianMs), sec(q.correctMs), sec(q.wrongMs), q.changed, q.rw, q.wr, q.discrimination]), [14, 14, 20, 22, 14, 14, 12, 24]);
    add("Ученик и вопрос, с", ["ФИО", s.registration.levelLabel, ...qids], ins.people.map(p => [p.name, p.level, ...qids.map(q => sec(p.q[q]?.ms || 0))]), [28, 10, ...qids.map(() => 12)]);
    add("Внимание", ["ФИО", s.registration.levelLabel, "%", "Внимание", "Причины", "Серьёзных", "Средних", "Мелких", "Чистое время, мин", "Вне окна, мин", "Без связи, мин"],
      ins.people.map(p => [p.name, p.level, p.percent, ATTENTION_LABEL[p.attention.level], p.attention.reasons.map(r => r.text).join("; "), p.counts.HIGH, p.counts.MEDIUM, p.counts.LOW, min(p.activeMs), min(p.awayMs), min(p.lostMs)]), [28, 10, 8, 12, 60, 11, 10, 10, 18, 15, 15]);
    if (ins.pairs.length) add("Похожие работы", ["Ученик", "Ученик 2", "Одинаковых ошибок", "Оба ошиблись", "Почти одновременно", "Сходство", "Вопросы"],
      ins.pairs.map(p => [p.aName, p.bName, p.same, p.bothWrong, p.near, ATTENTION_LABEL[p.level], p.questions.join(", ")]), [28, 28, 18, 14, 20, 12, 50]);
  }

  const buf = await wb.xlsx.writeBuffer();
  const url = URL.createObjectURL(new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  const a = document.createElement("a");
  a.href = url; a.download = `${exam.title.replace(/[\\/:*?"<>|]/g, " ")} — результаты ${new Date().toLocaleDateString("ru-RU")}.xlsx`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
