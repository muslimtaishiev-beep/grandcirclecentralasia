import React, { useEffect, useRef, useState } from "react";

/** Письмо глазами получателя: телефон, почтовая шапка, само письмо. */
export default function EmailPhone({ subject, html, sender, color }: { subject: string; html: string; sender: string; color: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [h, setH] = useState(600);
  const fit = () => { const d = frame.current?.contentDocument; if (d?.body) setH(Math.max(300, d.documentElement.scrollHeight)); };
  useEffect(() => { const id = setTimeout(fit, 60); return () => clearTimeout(id); }, [html]);
  const time = new Date().toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
  return (
    <div className="lg:sticky lg:top-4 mx-auto w-full max-w-[360px]">
      <div className="rounded-[2.6rem] border-[10px] border-slate-900 bg-white shadow-2xl overflow-hidden relative">
        <div className="absolute top-0 inset-x-0 mx-auto h-5 w-28 bg-slate-900 rounded-b-2xl z-10" />
        <div className="flex justify-between px-6 pt-1.5 pb-1 text-[11px] font-semibold text-slate-900"><span>{time}</span><span>5G ▮▮▮</span></div>
        <div className="h-[620px] overflow-y-auto bg-white">
          <div className="px-4 pt-3 pb-2 border-b border-slate-200">
            <div className="text-[17px] font-bold text-slate-900 leading-snug break-words">{subject}</div>
            <div className="flex items-center gap-2.5 mt-2.5">
              <div className="w-9 h-9 rounded-full text-white grid place-items-center font-bold text-sm shrink-0" style={{ background: color }}>{sender[0]?.toUpperCase()}</div>
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-semibold text-slate-900 truncate">{sender}</div>
                <div className="text-[11px] text-slate-500 truncate">кому: мне</div>
              </div>
              <span className="text-[11px] text-slate-500">{time}</span>
            </div>
          </div>
          <iframe ref={frame} title="Письмо" srcDoc={html} sandbox="allow-same-origin" onLoad={fit} className="w-full block border-0" style={{ height: h }} />
        </div>
      </div>
    </div>
  );
}
