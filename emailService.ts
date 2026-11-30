import { sendLogged } from "./src/server/mailLog.js";
import { appUrl } from "./src/server/emailEvents.js";



function escapeHtml(value: string): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Настройки писем организации: имя отправителя, адрес для ответов, подпись. */
export interface TenantEmailSettings { fromName?: string; replyTo?: string; signature?: string }

function emailShell(tenantName: string, bodyHtml: string, signature = ""): string {
  const safeName = escapeHtml(tenantName || "Образовательная платформа");
  return `<!DOCTYPE html>
<html lang="ru">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="margin:0;padding:0;background-color:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f1f5f9;padding:32px 16px;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background-color:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 1px 3px rgba(15,23,42,0.08);">
        <tr>
          <td style="background:linear-gradient(135deg,#4f46e5,#7c3aed);padding:28px 32px;">
            <span style="color:#ffffff;font-size:18px;font-weight:700;letter-spacing:0.2px;">${safeName}</span>
          </td>
        </tr>
        <tr><td style="padding:32px;">${bodyHtml}</td></tr>
        <tr>
          <td style="padding:20px 32px;background-color:#f8fafc;border-top:1px solid #e2e8f0;">
            <p style="margin:0;font-size:12px;line-height:18px;color:#94a3b8;">
${signature ? `<p style="margin:0 0 8px;font-size:13px;line-height:20px;color:#475569;white-space:pre-line;">${escapeHtml(signature)}</p>` : ""}
              Это автоматическое письмо, отвечать на него не нужно. Если вы считаете, что получили его по ошибке — просто проигнорируйте.
            </p>
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

interface TestResultEmailParams {
  /** Организация: письмо уйдёт с её ящика (если подключён) и попадёт в журнал писем. */
  tenantId?: string;
  email?: TenantEmailSettings;
  to: string;
  studentName: string;
  tenantName: string;
  grade: number;
  scores: { russian?: number; math?: number; logic?: number; english?: number; total?: number };
  maxScoreSnapshot?: number;
  shortId: string;
}

export async function sendTestResultEmail(params: TestResultEmailParams): Promise<{ sent: boolean; reason?: string }> {
  if (!params.to || !params.to.includes("@")) return { sent: false, reason: "Invalid recipient email" };

  const { studentName, tenantName, grade, scores, maxScoreSnapshot, shortId } = params;
  const total = scores.total ?? 0;
  const percent = maxScoreSnapshot ? Math.round((total / maxScoreSnapshot) * 100) : null;

  const rows = [
    ["Русский язык", scores.russian],
    ["Математика", scores.math],
    ["Логика", scores.logic],
    ["Английский язык", scores.english],
  ].filter(([, v]) => v !== undefined && v !== null);

  const rowsHtml = rows.map(([label, val]) => `
    <tr>
      <td style="padding:10px 0;border-bottom:1px solid #f1f5f9;color:#475569;font-size:14px;">${escapeHtml(String(label))}</td>
      <td style="padding:10px 0;border-bottom:1px solid #f1f5f9;color:#0f172a;font-size:14px;font-weight:700;text-align:right;">${escapeHtml(String(val))}</td>
    </tr>`).join("");

  const body = `
    <p style="margin:0 0 4px;font-size:13px;color:#64748b;text-transform:uppercase;letter-spacing:0.4px;font-weight:600;">Результаты тестирования</p>
    <h1 style="margin:0 0 20px;font-size:22px;color:#0f172a;">Здравствуйте, ${escapeHtml(studentName)}!</h1>
    <p style="margin:0 0 24px;font-size:14px;line-height:22px;color:#475569;">
      Вы успешно завершили вступительное тестирование (${escapeHtml(String(grade))} класс). Ниже — ваши результаты по предметам.
    </p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:20px;">
      ${rowsHtml}
    </table>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#eef2ff;border-radius:12px;">
      <tr>
        <td style="padding:18px 20px;">
          <div style="font-size:13px;color:#4338ca;font-weight:600;">Общий балл</div>
          <div style="font-size:28px;color:#1e1b4b;font-weight:800;margin-top:2px;">
            ${total}${maxScoreSnapshot ? ` из ${maxScoreSnapshot}` : ""}
            ${percent !== null ? `<span style="font-size:15px;color:#4338ca;font-weight:600;"> (${percent}%)</span>` : ""}
          </div>
        </td>
      </tr>
    </table>
    <p style="margin:24px 0 0;font-size:13px;line-height:20px;color:#94a3b8;">
      Ваш номер участника: <strong style="color:#475569;">${escapeHtml(shortId)}</strong>. Сохраните его — он понадобится при обращении в приёмную комиссию.
    </p>`;

  try {
    return await sendLogged({
      tenantId: params.tenantId, kind: "result", label: studentName,
      fromName: params.email?.fromName || tenantName || "Приёмная комиссия",
      replyTo: params.email?.replyTo,
      to: params.to,
      subject: `Результаты вступительного тестирования — ${studentName}`,
      html: emailShell(tenantName, body, params.email?.signature || ""),
    });
  } catch (e: any) {
    return { sent: false, reason: e?.message || "Ошибка отправки" };
  }
}

interface StaffInviteEmailParams {
  tenantId?: string;
  email?: TenantEmailSettings;
  to: string;
  fullName: string;
  tenantName: string;
  role: string;
  resetLink: string;
  /** invite — «установить пароль»; existing — уже есть аккаунт, «Войти»; reset — сменить пароль. */
  mode?: "invite" | "existing" | "reset";
}

export async function sendStaffInviteEmail(params: StaffInviteEmailParams): Promise<{ sent: boolean; reason?: string }> {
  if (!params.to || !params.to.includes("@")) return { sent: false, reason: "Invalid recipient email" };

  const { fullName, tenantName, role, resetLink } = params;
  const mode = params.mode || "invite";
  const lead = mode === "existing" ? "Войдите своей учётной записью — организация появится в списке."
    : "Чтобы начать работу, задайте пароль по кнопке ниже. Ссылка действует 7 дней; если не успеете — попросите администратора прислать новую.";
  const cta = mode === "existing" ? "Войти" : mode === "reset" ? "Установить новый пароль" : "Установить пароль и войти";
  const intro = mode === "reset"
    ? `Администратор «<strong style="color:#0f172a;">${escapeHtml(tenantName)}</strong>» отправил вам ссылку, чтобы задать пароль для входа в рабочее пространство.`
    : `Вас пригласили присоединиться к рабочему пространству
      «<strong style="color:#0f172a;">${escapeHtml(tenantName)}</strong>»${role ? ` в роли
      <strong style="color:#0f172a;">${escapeHtml(role)}</strong>` : ""}.`;

  const body = `
    <p style="margin:0 0 4px;font-size:13px;color:#64748b;text-transform:uppercase;letter-spacing:0.4px;font-weight:600;">${mode === "reset" ? "Пароль для входа" : "Приглашение в команду"}</p>
    <h1 style="margin:0 0 20px;font-size:22px;color:#0f172a;">Здравствуйте, ${escapeHtml(fullName)}!</h1>
    <p style="margin:0 0 20px;font-size:14px;line-height:22px;color:#475569;">
      ${intro}
    </p>
    <p style="margin:0 0 28px;font-size:14px;line-height:22px;color:#475569;">
      ${lead}
    </p>
    <table role="presentation" cellpadding="0" cellspacing="0">
      <tr>
        <td style="border-radius:10px;background:linear-gradient(135deg,#4f46e5,#7c3aed);">
          <a href="${escapeHtml(resetLink)}" style="display:inline-block;padding:14px 28px;color:#ffffff;font-size:14px;font-weight:700;text-decoration:none;">
            ${cta}
          </a>
        </td>
      </tr>
    </table>
    <p style="margin:24px 0 0;font-size:12px;line-height:18px;color:#94a3b8;">
      Если кнопка не работает, скопируйте эту ссылку в браузер:<br>
      <span style="word-break:break-all;color:#64748b;">${escapeHtml(resetLink)}</span>
    </p>`;

  try {
    return await sendLogged({
      tenantId: params.tenantId, kind: "invite", label: fullName,
      fromName: params.email?.fromName || tenantName || "Образовательная платформа",
      replyTo: params.email?.replyTo,
      to: params.to,
      subject: mode === "reset" ? `Пароль для входа — «${tenantName}»` : `Приглашение в «${tenantName}»`,
      html: emailShell(tenantName, body, params.email?.signature || ""),
    });
  } catch (e: any) {
    return { sent: false, reason: e?.message || "Ошибка отправки" };
  }
}

export interface FormTicketEmailParams {
  tenantId?: string;
  email?: TenantEmailSettings;
  to: string;
  applicantName: string;
  eventTitle: string;
  qrToken: string;
  ticketUrl?: string;
  details?: Record<string, string>;
}

export async function sendFormTicketEmail(params: FormTicketEmailParams): Promise<{ sent: boolean; reason?: string }> {
  if (!params.to || !params.to.includes("@")) return { sent: false, reason: "Invalid recipient email" };

  const { applicantName, eventTitle, qrToken, ticketUrl, details } = params;
  // Ссылка — на адрес платформы из настроек; своего домена у организаций в коде нет.
  const link = ticketUrl || `${await appUrl()}/track/${encodeURIComponent(qrToken)}`;

  let detailsRows = "";
  if (details && Object.keys(details).length > 0) {
    detailsRows = Object.entries(details)
      .filter(([, v]) => v && String(v).trim())
      .map(([k, v]) => `
        <tr>
          <td style="padding:8px 0;border-bottom:1px solid #f1f5f9;color:#64748b;font-size:13px;">${escapeHtml(k)}</td>
          <td style="padding:8px 0;border-bottom:1px solid #f1f5f9;color:#0f172a;font-size:14px;font-weight:600;text-align:right;">${escapeHtml(String(v))}</td>
        </tr>`)
      .join("");
  }

  const body = `
    <p style="margin:0 0 4px;font-size:13px;color:#64748b;text-transform:uppercase;letter-spacing:0.4px;font-weight:600;">Электронный билет</p>
    <h1 style="margin:0 0 16px;font-size:22px;color:#0f172a;">Здравствуйте, ${escapeHtml(applicantName || "участник")}!</h1>
    <p style="margin:0 0 24px;font-size:14px;line-height:22px;color:#475569;">
      Спасибо за регистрацию на мероприятие «<strong style="color:#0f172a;">${escapeHtml(eventTitle || "Мероприятие")}</strong>». Ваш электронный билет успешно сформирован.
    </p>
    
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:linear-gradient(135deg,#1e1b4b,#312e81);border-radius:14px;margin-bottom:24px;color:#ffffff;">
      <tr>
        <td style="padding:24px;text-align:center;">
          <div style="font-size:12px;text-transform:uppercase;letter-spacing:1px;color:#c7d2fe;margin-bottom:6px;">Код билета / QR-токен</div>
          <div style="font-size:28px;font-weight:800;letter-spacing:3px;font-family:monospace;color:#ffffff;">${escapeHtml(qrToken)}</div>
        </td>
      </tr>
    </table>

    ${detailsRows ? `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:24px;">
      ${detailsRows}
    </table>` : ""}

    <table role="presentation" cellpadding="0" cellspacing="0" style="margin:24px 0;">
      <tr>
        <td style="border-radius:10px;background:linear-gradient(135deg,#4f46e5,#7c3aed);">
          <a href="${escapeHtml(link)}" style="display:inline-block;padding:14px 28px;color:#ffffff;font-size:14px;font-weight:700;text-decoration:none;">
            Открыть билет и QR-код
          </a>
        </td>
      </tr>
    </table>

    <p style="margin:24px 0 0;font-size:12px;line-height:18px;color:#94a3b8;">
      Сохраните этот код или письмо. Вы сможете предъявить QR-код или уникальный номер билета при входе на мероприятие.
    </p>`;

  try {
    return await sendLogged({
      tenantId: params.tenantId, kind: "ticket", label: applicantName || eventTitle,
      fromName: params.email?.fromName || eventTitle || "Билетная система",
      replyTo: params.email?.replyTo,
      to: params.to,
      subject: `Ваш билет на «${eventTitle}» — ${qrToken}`,
      html: emailShell(eventTitle, body, params.email?.signature || ""),
    });
  } catch (e: any) {
    return { sent: false, reason: e?.message || "Ошибка отправки" };
  }
}

