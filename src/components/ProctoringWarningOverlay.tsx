import React, { useEffect, useRef, useState } from 'react';
import { ProctoringEvent, PROCTORING_WARNING_MESSAGES } from '../lib/useProctoringEngine';

/**
 * Предупреждение прокторинга ученику: строка сверху, по одному за раз.
 * Нажатия проходят сквозь неё — отвечать на вопросы не мешает.
 */
const SHOW_MS = 4500;

export default function ProctoringWarningOverlay({ events, isActive }: { events: ProctoringEvent[]; isActive: boolean }) {
  const seen = useRef(new Set<string>());
  const [queue, setQueue] = useState<ProctoringEvent[]>([]);
  useEffect(() => {
    if (!isActive) return;
    const fresh = events.filter(e => !seen.current.has(e.id) && e.severity !== 'LOW' && PROCTORING_WARNING_MESSAGES[e.type]?.title);
    if (!fresh.length) return;
    fresh.forEach(e => seen.current.add(e.id));
    // Одинаковое подряд не повторяем и не копим длинную очередь: показанное должно относиться к сейчас.
    setQueue(q => [...q, ...fresh.filter(e => !q.some(x => x.type === e.type))].slice(0, 3));
  }, [events, isActive]);
  const cur = queue[0];
  useEffect(() => {
    if (!cur) return;
    const t = setTimeout(() => setQueue(q => q.slice(1)), SHOW_MS);
    return () => clearTimeout(t);
  }, [cur]);
  if (!isActive || !cur) return null;
  const m = PROCTORING_WARNING_MESSAGES[cur.type];
  return (
    <div role="alert" className="fixed top-3 left-1/2 -translate-x-1/2 z-[75] pointer-events-none w-[min(440px,calc(100vw-24px))] rounded border-2 px-4 py-3"
      style={{ background: 'var(--ex-bg, #fff)', color: 'var(--ex-ink, #1a1c20)', borderColor: 'var(--ex-warn, #9a1f1f)' }}>
      <div className="font-semibold">{m.title}</div>
      <div className="text-sm opacity-80">{m.body}</div>
    </div>
  );
}
