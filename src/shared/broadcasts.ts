import { EMPTY_EMAIL_TEMPLATE, sanitizeEmailTemplate, type EmailTemplate } from "./emailTemplate.js";

/**
 * Рассылки организации по подписчикам. Письмо — тот же EmailTemplate, что у
 * остальных писем, и рисует его тот же renderEmail; отличие — ссылка отписки.
 */
export type BroadcastStatus = "draft" | "scheduled" | "sending" | "done" | "stopped";
export const BROADCAST_STATUS: Record<BroadcastStatus, string> = {
  draft: "Черновик", scheduled: "Запланирована", sending: "Отправляется", done: "Отправлена", stopped: "Остановлена",
};

export type AudienceCity = "all" | "yes" | "no";
export const AUDIENCE_CITY: { id: AudienceCity; label: string }[] = [
  { id: "all", label: "Все" }, { id: "yes", label: "Из города форума" }, { id: "no", label: "Из других мест" },
];

export interface BroadcastCounts { total: number; sent: number; failed: number }
export interface Broadcast {
  id: string;
  status: BroadcastStatus;
  mail: EmailTemplate;
  city: AudienceCity;
  counts: BroadcastCounts;
  scheduledAt: number;
  startedAt: number;
  finishedAt: number;
  createdAt: number;
  createdByName: string;
  updatedAt: number;
}

export const EMPTY_BROADCAST_MAIL: EmailTemplate = { ...EMPTY_EMAIL_TEMPLATE, buttonUrl: "" };

export function sanitizeBroadcast(raw: unknown): { mail: EmailTemplate; city: AudienceCity } {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const mail = sanitizeEmailTemplate(r.mail);
  // Имени у подписчика нет, поэтому из подстановок работает только «организация».
  return { mail: { ...mail, name: mail.name || mail.subject, kind: "any" }, city: r.city === "yes" || r.city === "no" ? r.city : "all" };
}

/** Чего не хватает, чтобы отправить; null — всё есть. */
export function broadcastProblem(m: EmailTemplate): string | null {
  if (!m.subject) return "Укажите тему письма";
  if (!m.title && !m.body) return "Напишите текст письма";
  if (m.buttonText && !/^https:\/\//.test(m.buttonUrl)) return "Укажите ссылку кнопки — она начинается с https://";
  return null;
}

export type SubscriberStatus = "pending" | "active" | "unsubscribed";
export const SUBSCRIBER_STATUS: Record<SubscriberStatus, string> = { pending: "Не подтвердил", active: "Подписан", unsubscribed: "Отписался" };
export interface Subscriber {
  id: string;
  channel: "email" | "phone";
  contact: string;
  city: "yes" | "no" | null;
  status: SubscriberStatus;
  source: "site" | "staff";
  consent: string;
  createdAt: number;
  confirmedAt: number;
  /** Письмо с подтверждением не ушло — причина. */
  mailError: string;
}

/** Писем за один заход планировщика (раз в минуту). У ящика Microsoft 365 предел 30 писем в минуту, и он общий с другими письмами. */
export const PER_RUN = 20;
