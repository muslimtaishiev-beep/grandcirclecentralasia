import React from "react";
import { Mail, MessageCircle, Phone } from "lucide-react";

/** Контакт и действия с ним: письмо — для почты, звонок и WhatsApp — для телефона. */
export default function ContactLinks({ channel, contact }: { channel: "email" | "phone"; contact: string }) {
  const a = "p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--accent)] hover:bg-[var(--bg-surface-hover)]";
  const pretty = contact.startsWith("+996") ? contact.replace(/^(\+996)(\d{3})(\d{3})(\d{3})$/, "$1 $2 $3 $4") : contact;
  return (
    <span className="inline-flex items-center gap-1 flex-wrap">
      <span className="font-medium break-all">{pretty}</span>
      {channel === "email"
        ? <a className={a} href={`mailto:${contact}`} title="Написать письмо" aria-label="Написать письмо"><Mail className="w-4 h-4" /></a>
        : <>
          <a className={a} href={`https://wa.me/${contact.slice(1)}`} target="_blank" rel="noopener noreferrer" title="WhatsApp" aria-label="WhatsApp"><MessageCircle className="w-4 h-4" /></a>
          <a className={a} href={`tel:${contact}`} title="Позвонить" aria-label="Позвонить"><Phone className="w-4 h-4" /></a>
        </>}
    </span>
  );
}
