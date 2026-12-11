# Формы и заявки на внешнем сайте — API

Документ самодостаточный. Чтобы сделать на своём сайте форму, которая отправляет заявки в кабинет организации, ищет и обновляет их, больше ничего знать не нужно.

**Адрес сервера:** `https://www.studyfreeforum.com`
**Ответы:** JSON вида `{"success": true, ...}` либо `{"success": false, "error": "текст"}`. Текст ошибки написан по-русски, его можно показывать человеку как есть.

## Как это устроено

Анкеты организация ведёт у себя в кабинете («Заявки и QR»): поля, статусы, уведомления сотрудникам, письма заявителю. Сайт берёт поля оттуда и рисует форму сам. Когда анкету правят в кабинете, форма на сайте меняется без правки кода.

Есть два уровня доступа:

| Что | Ключ | Где вызывать |
|---|---|---|
| Показать форму, отправить заявку, статус по коду | не нужен | прямо из браузера |
| Искать заявки, менять их поля и статус, заводить заявки от имени сайта | **ключ API организации** | **только с сервера** (бэкенд, функция Vercel/Netlify, Google Apps Script) |

Ключ открывает все заявки организации с телефонами и почтами. **Его нельзя вставлять в код страницы**: всё, что попало в браузер, видно любому посетителю.

## Данные организации

- **`tenantId`:** `org_future_leaders` («Академия будущих лидеров»).
- **`formId`:** идентификатор анкеты. В кабинете он виден в адресе формы `/form/<formId>`.

| Анкета | `formId` | В общем списке |
|---|---|---|
| **Запись на экскурсию по школе** | `form_1797016020605` | да |
| Предложения по улучшению школы | `form_1789541783872` | да |
| Анкета для родителей АБЛ Орто-Сай | `form_1789023839447` | нет |
| Идеи и предложения для агитационной работы парламента | `form_1789491208354` | нет |
| Анонимная обратная связь от учащихся АБЛ | `form_1793097683475` | нет |

«В общем списке» означает, что у анкеты в кабинете включено «Показывать на внешних сайтах», поэтому она приходит в `GET /api/forms/public/list`. Остальные анкеты тоже работают, если знать их `formId`.

У каждой анкеты есть и готовая страница: `https://www.studyfreeforum.com/form/<formId>`. Её можно просто дать ссылкой или открыть кнопкой, без своей вёрстки.

---

## Обзор адресов

| Действие | Запрос | Ключ |
|---|---|---|
| Анкеты организации для сайта | `GET /api/forms/public/list?tenantId=…` | — |
| Поля анкеты | `GET /api/forms/public/{formId}` | — |
| Отправить заявку / поправить свою | `POST /api/forms/submit` | — |
| Статус заявки по коду | `GET /api/forms/track/{code}` | — |
| Повторно прислать билет на почту | `POST /api/forms/send-ticket` | — |
| Опубликованные заявки (витрина) | `GET /api/forms/public/{formId}/submissions` | — |
| Сколько заявок и сколько решено | `GET /api/forms/public/{formId}/stats` | — |
| Проверка кода и пароля команды | `POST /api/forms/team/check` | — |
| Поиск заявок | `POST /api/forms/submissions/search` | да |
| Создать или обновить заявку, сменить статус | `POST /api/forms/submissions/upsert` | да |
| Поменять поля заявки | `PATCH /api/forms/submissions/{submissionId}` | да |

---

## 1. Анкеты организации

```http
GET /api/forms/public/list?tenantId=org_future_leaders
```

```json
{
  "success": true,
  "org": { "id": "org_future_leaders", "name": "Академия будущих лидеров", "logoUrl": "/school_logo.png", "primaryColor": "#000000", "tickets": { "submitButtonLabel": "Отправить заявку", "successTitle": "Заявка принята!" } },
  "forms": [
    { "id": "form_1797016020605", "title": "Запись на экскурсию по школе", "description": "…", "mode": "application" }
  ]
}
```

Если `logoUrl` начинается с `/`, перед ним нужен адрес сервера.

## 2. Поля анкеты

```http
GET /api/forms/public/form_1797016020605
```

```json
{
  "success": true,
  "org": { "name": "Академия будущих лидеров", "logoUrl": "/school_logo.png", "primaryColor": "#000000", "tickets": { "...": "…" } },
  "form": {
    "id": "form_1797016020605",
    "title": "Запись на экскурсию по школе",
    "description": "Для семей, которые хотят отдать ребёнка в Академию будущих лидеров. Мы позвоним и подтвердим время.",
    "mode": "application",
    "qrTrackingEnabled": true,
    "fields": [
      { "id": "field_1797016020606", "type": "text", "label": "Ваше ФИО", "required": true },
      { "id": "field_1797016020609", "type": "section", "label": "Ребёнок" },
      { "id": "field_1797016020611", "type": "select", "label": "В какой класс поступает", "required": true, "options": ["1 класс", "…", "11 класс"] }
    ]
  }
}
```

Закрытая анкета отвечает `410` с `closed: true` и текстом в `error`. В этом случае покажите текст и не рисуйте форму.

### Поля

Общие свойства поля:
- `id`, `label`, `type`;
- `required`;
- `placeholder`;
- `hint` — подпись под вопросом;
- `options` — варианты ответа у списков;
- `showIf`.

| `type` | Что рисовать | Что отправлять |
|---|---|---|
| `text` | однострочное поле | строка |
| `textarea` | многострочное поле | строка |
| `email` | поле почты | строка; неверный адрес → `400` |
| `number` | числовое поле | строка или число |
| `date` | выбор даты | `"2026-12-20"` |
| `select` | выпадающий список из `options` | строка — один из вариантов |
| `radio` | кнопки-варианты из `options` | строка — один из вариантов |
| `multi` | флажки из `options` | массив строк. `maxSelect` — сколько можно выбрать (0 — без предела). При `allowOther: true` можно прислать `"Другое: свой текст"` |
| `checkbox` | одна галочка | `true` / `false` |
| `file` | загрузка файла | data-URL (`data:image/png;base64,…`): до 650 КБ на файл и ~900 КБ на все файлы заявки. Большое лучше присылать ссылкой |
| `section` | заголовок раздела | ничего — это не поле |

**Условные вопросы.** Если у поля есть `showIf: { "field": "<id>", "in": ["вариант", …] }`, оно показывается, только когда ответ на поле `field` — один из вариантов `in`. У `multi` достаточно, чтобы был отмечен хотя бы один из них. Скрытое поле не обязательно, и сервер его ответ не сохранит.

## 3. Отправить заявку

```http
POST /api/forms/submit
Content-Type: application/json

{
  "formId": "form_1797016020605",
  "data": {
    "field_1797016020606": "Асанова Айгуль",
    "field_1797016020607": "+996 555 123456",
    "field_1797016020608": "aigul@example.com",
    "field_1797016020610": "Нурислам",
    "field_1797016020611": "5 класс",
    "field_1797016020612": "Школа №5",
    "field_1797016020614": "2026-12-20",
    "field_1797016020615": "9:00–12:00",
    "field_1797016020616": "2",
    "field_1797016020617": "Instagram",
    "field_1797016020618": ""
  }
}
```

Ответ:

```json
{
  "success": true,
  "updated": false,
  "submissionId": "gB9W718qlZVug8mArJNa",
  "qrToken": "AUTNX22TAJ",
  "editToken": "q3Jv…",
  "trackUrl": "/track/AUTNX22TAJ",
  "mode": "application",
  "message": "Заявка принята."
}
```

- Ключи `data` — это `id` полей. Сервер берёт только поля анкеты; лишние простые значения (до 30 штук) сохраняются как есть, объекты отбрасываются.
- Если не хватает обязательных полей → `400` «Заполните обязательные поля: …».
- **`trackUrl`** — страница статуса заявки для человека: `https://www.studyfreeforum.com/track/AUTNX22TAJ`. Покажите её ссылкой или QR после отправки.
- **`editToken`** — секрет для правки своей заявки. Если хотите дать человеку дописать заявку позже, сохраните его в `localStorage` и пришлите тот же запрос с `"editToken": "…"`: заявка обновится, а не создастся новая.
- Сотрудникам, подписанным на анкету, сразу приходит уведомление на сайте и в Telegram. Если у анкеты выбран шаблон письма, заявителю уходит письмо.

## 4. Статус по коду

```http
GET /api/forms/track/AUTNX22TAJ
```

```json
{
  "success": true,
  "submission": {
    "code": "AUTNX22TAJ",
    "formTitle": "Запись на экскурсию по школе",
    "applicantName": "Асанова Айгуль",
    "status": "approved",
    "statusLabel": "Одобрено",
    "statusColor": "#10b981",
    "createdAt": { "_seconds": 1797016035 },
    "history": [ { "status": "approved", "label": "Одобрено", "note": "Ждём вас 20 декабря в 10:00", "at": { "_seconds": 1797020000 } } ]
  }
}
```

`note` — ответ сотрудника при смене статуса. Даты приходят как `{"_seconds": …}`; умножьте на 1000 для `new Date()`.

### Статусы

| `status` | Подпись |
|---|---|
| `new` | Заявка принята |
| `review` | На рассмотрении |
| `testing` | Тестирование |
| `waitlist` | Лист ожидания |
| `approved` | Одобрено |
| `paid` | Оплачено |
| `checked_in` | Гость пришёл |
| `rejected` | Отклонено |
| `cancelled` | Отменена |

Организация может переименовать статусы у своей анкеты. Подпись для показа всегда берите из ответа (`statusLabel` / `status_label`).

---

## Ключ API

Ключ выдаёт организация: «Администрирование → Интеграции → Ключ API». Ключ показывается один раз, после перевыпуска старый перестаёт работать.

```http
X-Api-Key: sf_live_…
X-Tenant-ID: org_future_leaders
```

- `X-Tenant-ID` можно не передавать: организация определяется по ключу.
- Можно и так: `Authorization: Bearer sf_live_…`.
- В «Интеграциях» можно указать **разрешённые сайты**. Тогда запрос из браузера с другого сайта получит `403 ORIGIN_NOT_ALLOWED`. Запросы с сервера (без заголовка `Origin`) проходят всегда.
- Лимит — 30 запросов в минуту на ключевые адреса, дальше `429`.
- Ключ видит только анкеты своей организации: чужая анкета → `403`.

## 5. Поиск заявок

```http
POST /api/forms/submissions/search
Content-Type: application/json
X-Api-Key: <КЛЮЧ>

{
  "form_id": "form_1797016020605",
  "filter": { "field_id": "field_1797016020607", "value": "555 123456", "exact_match": false },
  "limit": 50,
  "offset": 0
}
```

- `filter` можно не передавать — придут все заявки анкеты, новые первыми.
- Без `field_id` поиск идёт по всем ответам, имени, телефону, почте и коду.
- `exact_match: true` (по умолчанию) — точное совпадение без учёта регистра, пробелов и дефисов; `false` — «содержит».
- `limit` — до 200.

Ответ:

```json
{
  "success": true,
  "total": 1,
  "limit": 50,
  "offset": 0,
  "submissions": [
    {
      "submission_id": "gB9W718qlZVug8mArJNa",
      "form_id": "form_1797016020605",
      "code": "AUTNX22TAJ",
      "status": "new",
      "status_label": "Заявка принята",
      "applicant_name": "Асанова Айгуль",
      "applicant_phone": "+996 555 123456",
      "applicant_email": "aigul@example.com",
      "data": { "field_1797016020606": "Асанова Айгуль", "field_1797016020614": "2026-12-20" },
      "history": [ { "status": "new", "at": { "_seconds": 1797016035 } } ],
      "created_at": { "_seconds": 1797016035 },
      "updated_at": { "_seconds": 1797016035 }
    }
  ]
}
```

## 6. Создать или обновить заявку, сменить статус

```http
POST /api/forms/submissions/upsert
Content-Type: application/json
X-Api-Key: <КЛЮЧ>

{
  "form_id": "form_1797016020605",
  "match_by": { "field_id": "field_1797016020607", "value": "+996 555 123456" },
  "data": { "field_1797016020614": "2026-12-21" },
  "status": "approved"
}
```

- Какую заявку обновить, определяется так:
  1. `submission_id` или `code` (код QR), если они переданы;
  2. иначе `match_by` — по значению поля. Без `field_id` сверка идёт по коду, коду команды и почте.
- Если заявка не нашлась, создаётся новая.
- `data` дописывается к ответам. Ключами могут быть `id` полей или их названия.
- `status` — один из статусов анкеты (таблица выше); смена попадает в историю заявки.

Ответ: `{ "success": true, "action": "updated" | "created", "submission_id": "…", "code": "…", "data": { … } }`.

## 7. Поменять поля заявки

```http
PATCH /api/forms/submissions/gB9W718qlZVug8mArJNa
Content-Type: application/json
X-Api-Key: <КЛЮЧ>

{ "fields": { "field_1797016020618": "Придут с бабушкой" } }
```

Ответ: `{ "success": true, "submission_id": "…", "updated_at": "2026-12-12T…Z", "fields": { … } }`. Если клиент не умеет `PATCH`, подойдёт `POST /api/forms/submissions/{submissionId}/update` с тем же телом.

---

## Остальное

- **`POST /api/forms/send-ticket`** — повторно прислать билет или письмо по заявке. Тело: `{ "qrToken": "…" }` или `{ "formId": "…", "email": "…" }`. Письмо уходит только на почту из заявки. Не чаще одного письма на заявку в 2 минуты.
- **`GET /api/forms/public/{formId}/submissions`** — заявки, которые сотрудники вручную отметили «показать на витрине». Персональные поля вырезаются. Подходит для страницы «что предложили ученики».
- **`GET /api/forms/public/{formId}/stats`** — `{ total, resolved }`: сколько заявок всего и сколько одобрено.
- **`POST /api/forms/team/check`** — `{ formId, code, password }`. Для командных конкурсов: без верного пароля возвращает только `found`.

## Ошибки

| Код | Когда |
|---|---|
| `400` | не заполнены обязательные поля, неверная почта, нет `form_id` |
| `401` | нет ключа или ключ неверный |
| `403` | анкета другой организации; сайт не в списке разрешённых (`ORIGIN_NOT_ALLOWED`) |
| `404` | анкета или заявка не найдена |
| `410` | приём по анкете закрыт |
| `413` | заявка или файлы слишком большие |
| `429` | слишком много запросов — подождать минуту |

Общий предел — 500 запросов в минуту с одного адреса.

---

## Пример: форма записи на экскурсию на своём сайте

Рисует любую анкету по её полям: условные вопросы, разделы, флажки. Ключ не нужен.

```html
<form id="tour"></form>
<div id="done" hidden></div>
<script>
const BASE = "https://www.studyfreeforum.com";
const FORM_ID = "form_1797016020605";
const el = (tag, attrs = {}, text = "") => Object.assign(document.createElement(tag), attrs, text ? { textContent: text } : {});

async function start() {
  const r = await fetch(`${BASE}/api/forms/public/${FORM_ID}`);
  const j = await r.json();
  const form = document.getElementById("tour");
  if (!j.success) { form.replaceWith(el("p", {}, j.error)); return; }
  const fields = j.form.fields;
  form.append(el("h2", {}, j.form.title));

  for (const f of fields) {
    const box = el("div", { className: "field" });
    box.dataset.id = f.id;
    if (f.type === "section") { box.append(el("h3", {}, f.label)); form.append(box); continue; }
    box.append(el("label", {}, f.label + (f.required ? " *" : "")));
    let input;
    if (f.type === "textarea") input = el("textarea");
    else if (f.type === "select") { input = el("select"); input.append(el("option", { value: "" }, "—")); f.options.forEach(o => input.append(el("option", { value: o }, o))); }
    else if (f.type === "radio" || f.type === "multi") {
      input = el("div");
      f.options.forEach(o => { const l = el("label"); l.append(el("input", { type: f.type === "radio" ? "radio" : "checkbox", name: f.id, value: o }), " " + o); input.append(l); });
    }
    else if (f.type === "checkbox") input = el("input", { type: "checkbox" });
    else input = el("input", { type: { email: "email", date: "date", number: "number" }[f.type] || "text", placeholder: f.placeholder || "" });
    input.name = f.id;
    box.append(input);
    if (f.hint) box.append(el("small", {}, f.hint));
    form.append(box);
  }
  form.append(el("button", { type: "submit" }, j.org?.tickets?.submitButtonLabel || "Отправить"));

  const values = () => {
    const data = {};
    for (const f of fields) {
      if (f.type === "section") continue;
      if (f.type === "radio") data[f.id] = form.querySelector(`[name="${f.id}"]:checked`)?.value || "";
      else if (f.type === "multi") data[f.id] = [...form.querySelectorAll(`[name="${f.id}"]:checked`)].map(x => x.value);
      else if (f.type === "checkbox") data[f.id] = form.elements[f.id].checked;
      else data[f.id] = form.elements[f.id].value.trim();
    }
    return data;
  };
  // Условные вопросы: поле видно, только если ответ на другое поле — один из вариантов.
  const refresh = () => {
    const v = values();
    for (const f of fields) {
      const c = f.showIf, box = form.querySelector(`[data-id="${f.id}"]`);
      const a = c ? v[c.field] : null;
      box.hidden = !!c && !(Array.isArray(a) ? a.some(x => c.in.includes(x)) : c.in.includes(String(a ?? "")));
    }
  };
  form.addEventListener("input", refresh); refresh();

  form.addEventListener("submit", async e => {
    e.preventDefault();
    const data = values();
    for (const f of fields) if (form.querySelector(`[data-id="${f.id}"]`).hidden) delete data[f.id];
    const res = await fetch(`${BASE}/api/forms/submit`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ formId: FORM_ID, data }) });
    const out = await res.json();
    if (!out.success) { alert(out.error); return; }
    form.hidden = true;
    const done = document.getElementById("done");
    done.hidden = false;
    done.append(el("h3", {}, j.org?.tickets?.successTitle || "Заявка принята!"), el("a", { href: BASE + out.trackUrl, target: "_blank" }, "Статус заявки"));
  });
}
start();
</script>
```

Чтобы получать заявки к себе (в CRM или таблицу), сервер сайта раз в несколько минут вызывает `POST /api/forms/submissions/search` с ключом и забирает новые: они идут первыми.
