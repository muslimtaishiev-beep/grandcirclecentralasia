import { NAV_GROUPS } from "./navigation.js";
/**
 * Права доступа — единственный источник правды.
 *
 * До этого модуля в проекте жили ЧЕТЫРЕ несовместимые системы прав: строки
 * вида `crm:read`, матрица модулей `mod_*` с галочками view/edit/execute,
 * булевы флаги `canManageUsers` и список модулей тарифа `MODULE_*`. Понимала
 * навигацию только первая; матрица подмешивалась через хардкод-мапу, а
 * булевы флаги не читал вообще никто.
 *
 * Хуже того, два экрана писали права в РАЗНЫЕ поля одного документа, а
 * проверка объединяла их по ИЛИ: запрет, поставленный в «Правах и
 * сотрудниках», молча отменялся «Матрицей PBAC».
 *
 * Здесь всё сведено в одно: каталог прав, пресеты должностей, карта
 * «пункт меню → право» и единственная функция разрешения доступа.
 */

export type PermissionKey =
  // Тесты и прокторинг
  | "tests:read" | "tests:manage" | "tests:review" | "certificates:issue" | "placement:manage"
  // Обучение
  | "edu:schedule" | "edu:payroll"
  // CRM
  | "crm:read" | "crm:manage"
  // Работа и общение
  | "chat:use" | "tasks:use" | "docs:use" | "sheets:use" | "tickets:check"
  // Журналы делопроизводства
  | "journals:manage"
  | "journals:all"
  // Презентации
  | "presentations:manage"
  // Документы школы: папки, сборы документов, аналитика
  | "files:manage"
  // Поступающие: приём, психологическая диагностика
  | "admission:manage" | "psych:conduct" | "psych:view"
  // Приём заявок и бронирование
  | "intake:manage"
  // Заявки: кому из сотрудников слать уведомления в Telegram
  | "forms:notify"
  // Сайт мероприятия и рассылки по подписчикам
  | "site:manage" | "mailing:manage"
  // Администрирование
  | "team:manage" | "team:view" | "settings:manage" | "audit:view"
  // Финансы
  | "finance:view";

export interface PermissionDef {
  key: PermissionKey;
  label: string;
  description: string;
  category: string;
}

/** Каталог: подписи взяты из прежнего экрана «Права & Сотрудники». */
export const PERMISSIONS: PermissionDef[] = [
  { key: "tests:read", label: "Просмотр тестов", description: "Доступ к списку тестов и экзаменов", category: "Тесты и прокторинг" },
  { key: "tests:manage", label: "Создание и редактирование тестов", description: "Новые тесты, вопросы, время прохождения", category: "Тесты и прокторинг" },
  { key: "tests:review", label: "Проверка и прокторинг", description: "Кабинет проверки, снимки нарушений, отчёты", category: "Тесты и прокторинг" },
  { key: "certificates:issue", label: "Выдача сертификатов", description: "Регистрация и выгрузка PDF-сертификатов и справок", category: "Тесты и прокторинг" },
  { key: "placement:manage", label: "Вступительный срез", description: "Кабинет среза: варианты, результаты, распределение по классам", category: "Тесты и прокторинг" },

  { key: "edu:schedule", label: "Расписание и посещаемость", description: "Сетка занятий, списание занятий", category: "Обучение и журнал" },
  { key: "edu:payroll", label: "Расчёт зарплат", description: "Ставки и выплаты за проведённые занятия", category: "Обучение и журнал" },

  { key: "crm:read", label: "Просмотр CRM", description: "Контакты, заявки, воронка — только чтение", category: "CRM и продажи" },
  { key: "crm:manage", label: "Управление сделками", description: "Перемещение по воронке, редактирование контактов", category: "CRM и продажи" },

  { key: "chat:use", label: "Чаты", description: "Внутренняя переписка организации", category: "Работа" },
  { key: "tasks:use", label: "Задачи", description: "Доска задач и поручения", category: "Работа" },
  { key: "docs:use", label: "Документы", description: "Совместные документы и шаблоны", category: "Работа" },
  { key: "sheets:use", label: "Таблицы", description: "Совместные таблицы", category: "Работа" },
  { key: "tickets:check", label: "Проверка билетов", description: "Сканер QR на входе — отметка гостей", category: "Работа" },
  { key: "journals:manage", label: "Создание журналов", description: "Новые журналы из шаблонов; доступ к каждому журналу настраивается в нём самом", category: "Работа" },
  { key: "journals:all", label: "Все журналы", description: "Ответственный во всех журналах организации", category: "Работа" },
  { key: "admission:manage", label: "Поступающие: приём", description: "Карточки поступающих, академическая часть, направления на тест, бумажные результаты, решение", category: "Поступающие" },
  { key: "psych:conduct", label: "Психологическая диагностика", description: "Проводить диагностику по анкетам психолога и видеть её результаты", category: "Поступающие" },
  { key: "psych:view", label: "Просмотр психологических заключений", description: "Видеть психологические анкеты целиком (без права заполнять) — директор, завуч", category: "Поступающие" },
  { key: "files:manage", label: "Управление документами школы", description: "Папки и доступ к ним, сбор документов у сотрудников, проверка и аналитика сдачи", category: "Работа" },
  { key: "presentations:manage", label: "Управление презентациями", description: "Загрузка презентаций, удаление и настройка доступа ко всем презентациям организации", category: "Работа" },

  { key: "intake:manage", label: "Приём заявок и бронирование", description: "Потоки приёма с внешних сайтов, занимаемые ресурсы и брони", category: "CRM и продажи" },
  { key: "forms:notify", label: "Уведомления по заявкам", description: "Подключать сотрудников к уведомлениям о новых заявках формы в Telegram (сотрудник подтверждает)", category: "CRM и продажи" },

  { key: "site:manage", label: "Сайт мероприятия", description: "Дата, программа, спикеры, партнёры и вопросы на сайте; обращения гостей", category: "Мероприятие" },
  { key: "mailing:manage", label: "Рассылки и подписчики", description: "Контакты подписчиков, отправка рассылок, обращения гостей", category: "Мероприятие" },

  { key: "finance:view", label: "Финансовая сводка", description: "Касса, выплаты и поступления на главной", category: "Обучение и журнал" },

  { key: "team:view", label: "Просмотр сотрудников", description: "Список сотрудников, их доступ и входы — без изменений", category: "Администрирование" },
  { key: "team:manage", label: "Управление сотрудниками", description: "Приглашения, должности, назначение прав, отключение", category: "Администрирование" },
  { key: "settings:manage", label: "Настройки организации", description: "Название, реквизиты, разделы, модули, интеграции", category: "Администрирование" },
  { key: "audit:view", label: "Журнал действий", description: "Кто что делал в организации", category: "Администрирование" },
];

export const ALL_PERMISSION_KEYS: PermissionKey[] = PERMISSIONS.map(p => p.key);

/** Права, которые не делают сотрудника «не только психологом». */
const PSYCH_ONLY_ALLOWED = new Set<PermissionKey>(["psych:conduct", "psych:view", "chat:use", "tasks:use", "docs:use", "sheets:use"]);
/**
 * Только психолог: проводит диагностику и больше ничем в организации не
 * управляет. Ему не нужен общий дашборд — он сразу работает с поступающими.
 */
export const isPsychOnly = (granted: Set<PermissionKey>) =>
  granted.has("psych:conduct") && [...granted].every(p => PSYCH_ONLY_ALLOWED.has(p));
/** Видит ли вкладку «Админ» экзаменов (банк, конструктор, работы). */
export const canExamsAdmin = (granted: Set<PermissionKey>) => ["tests:manage", "placement:manage", "tests:review"].some(p => granted.has(p as PermissionKey));
/** Видит ли вкладку «Психолог» (поступающие). */
export const canAdmissions = (granted: Set<PermissionKey>) => ["admission:manage", "psych:conduct", "psych:view"].some(p => granted.has(p as PermissionKey));
export const isPermissionKey = (v: unknown): v is PermissionKey =>
  ALL_PERMISSION_KEYS.includes(v as PermissionKey);

/**
 * Короткие коды прав для custom claims Firebase.
 *
 * На все claims пользователя Firebase даёт 1000 байт, а сотрудник может
 * состоять в нескольких организациях. Поэтому в токен кладутся не ключи, а
 * двухбуквенные коды: правила Firestore проверяют их через hasPerm(tenantId, код)
 * и закрывают чувствительные записи (зарплаты, CRM) по правам, а не по
 * одному лишь членству.
 */
export const PERMISSION_CODES: Record<PermissionKey, string> = {
  "tests:read": "tr", "tests:manage": "tm", "tests:review": "tv", "certificates:issue": "ci", "placement:manage": "pm",
  "edu:schedule": "es", "edu:payroll": "ep",
  "crm:read": "cr", "crm:manage": "cm", "intake:manage": "ik", "forms:notify": "fn",
  "chat:use": "ch", "tasks:use": "ta", "docs:use": "dc", "sheets:use": "sh", "tickets:check": "tk", "journals:manage": "jm", "journals:all": "ja", "presentations:manage": "pr", "files:manage": "fm",
  "admission:manage": "ad", "psych:conduct": "ps", "psych:view": "pv",
  "team:manage": "tg", "settings:manage": "sg", "team:view": "tw", "audit:view": "au", "finance:view": "fv",
  "site:manage": "si", "mailing:manage": "ml",
};

export const encodePermissionCodes = (granted: Set<PermissionKey>): string =>
  ALL_PERMISSION_KEYS.filter(k => granted.has(k)).map(k => PERMISSION_CODES[k]).join(",");

/**
 * Системные роли с безусловным полным доступом.
 *
 * ТОЧНОЕ совпадение, а не поиск подстроки. Прежняя проверка искала подстроки
 * «admin», «руководитель», «директор» в названии роли — и любая созданная
 * владельцем должность «Директор по продажам» молча получала права на всё,
 * включая зарплаты и настройки. Для кастомных ролей это блокер.
 */
export const FULL_ACCESS_ROLES = new Set([
  "owner", "org:owner", "admin", "org:admin", "superadmin",
]);
// «Владелец» и «Администратор» из списка убраны: это ЧЕЛОВЕЧЕСКИЕ названия,
// и владелец мог завести должность «Администратор» с тремя галочками, а
// получить полный доступ. Системная роль — только служебный ключ.

export const hasFullAccess = (role: unknown): boolean =>
  FULL_ACCESS_ROLES.has(String(role ?? "").trim());

/** Имя, которое нельзя дать должности или метке: совпадает с системной ролью. */
export const isSystemRoleName = (name: unknown): boolean =>
  FULL_ACCESS_ROLES.has(String(name ?? "").trim().toLowerCase());

/** Пресеты должностей — стартовая точка, владелец правит галочки. */
export const ROLE_PRESETS: { name: string; description: string; permissions: PermissionKey[]; teacher?: boolean }[] = [
  {
    name: "Администратор",
    description: "Полный доступ, кроме биллинга",
    permissions: [...ALL_PERMISSION_KEYS],
  },
  {
    name: "Менеджер",
    description: "Заявки, CRM, общение",
    permissions: ["crm:read", "crm:manage", "chat:use", "tasks:use", "docs:use", "sheets:use", "tickets:check"],
  },
  {
    name: "Преподаватель",
    teacher: true,
    description: "Расписание, журнал, свои тесты",
    permissions: ["edu:schedule", "tests:read", "tests:review", "chat:use", "tasks:use", "docs:use"],
  },
  {
    name: "Проктор",
    description: "Наблюдение за экзаменами и проверка работ",
    permissions: ["tests:read", "tests:review", "chat:use", "tasks:use"],
  },
  {
    name: "Психолог",
    description: "Психологическая диагностика поступающих",
    permissions: ["psych:conduct", "chat:use", "tasks:use"],
  },
  {
    name: "Приёмная",
    description: "Карточки поступающих, направления, результаты",
    permissions: ["admission:manage", "tests:read", "chat:use", "tasks:use"],
  },
  {
    name: "Волонтёр",
    description: "Только проверка билетов на входе",
    permissions: ["tickets:check", "chat:use"],
  },
];

/**
 * Право, закрывающее пункт меню. `null` — пункт открыт всем сотрудникам.
 *
 * Дашборд и чат оставлены открытыми намеренно: новый сотрудник без единого
 * права не должен упираться в пустой экран без единой ссылки.
 */
/**
 * Полный список экранов воркспейса — для суперадмина, который выключает их
 * поштучно. Группировка по модулям (ORG_MODULES) грубее: она гасит раздел
 * целиком, а суперадмину нужен каждый экран отдельно.
 *
 * navKey совпадает с ключом NAV_PERMISSION — выключение здесь убирает и пункт
 * меню, и доступ к странице (RequirePermission смотрит сюда же).
 */
// Один экран может держать несколько пунктов меню («Оцифровка» живёт на экране «Документы») — в списке он один.
export const WORKSPACE_SCREENS: { key: string; label: string; group: string }[] = NAV_GROUPS.flatMap(g =>
  g.items.filter(i => i.screen).map(i => ({ key: i.screen as string, label: i.label, group: g.label })))
  .filter((s, i, all) => all.findIndex(x => x.key === s.key) === i);

/**
 * Экраны, которые нельзя выключать: без них воркспейс становится тупиком.
 * «Роли и доступы» и «Настройка воркспейса» — иначе организация закрывает
 * себе экран, где разделы включаются обратно, и вернуть его может только
 * платформа. Кто их видит, по-прежнему решают права.
 */
export const NON_HIDEABLE_SCREENS = new Set(["dashboard", "permissions", "workspaceSetup", "staff", "adminOverview"]);

export const NAV_PERMISSION: Record<string, PermissionKey | PermissionKey[] | null> = {
  dashboard: null,
  chat: "chat:use",
  tasks: "tasks:use",
  tickets: "tickets:check",
  docs: "docs:use",
  sheets: "sheets:use",
  // Открыт всем сотрудникам: каждый видит только журналы, к которым ему
  // дали доступ в настройках самого журнала.
  journals: null,
  // Открыт всем сотрудникам: каждый видит презентации, которые ему открыты.
  presentations: null,
  // Открыт всем сотрудникам: папки видны по их доступу, сборы — адресатам.
  schoolDocs: null,
  schedule: "edu:schedule",
  subscriptions: "edu:schedule",
  payroll: "edu:payroll",
  crm: ["crm:read", "crm:manage"],
  // Экзамены: банк вопросов, конструктор, проверка. Права — прежние тестовые.
  // Экзамены: вкладка «Админ» — тестовые права, вкладка «Психолог» — поступающие.
  exams: ["tests:manage", "placement:manage", "tests:review", "admission:manage", "psych:conduct", "psych:view"],
  // Поступающие: приёмная, психологи и те, кто читает их заключения.
  admissions: ["admission:manage", "psych:conduct", "psych:view"],
  tests: ["tests:read", "tests:manage"],
  testsManage: ["tests:review", "tests:manage"],
  // Срез: своё право (раньше — роль с подстрокой «завуч» в названии).
  placement: ["placement:manage", "tests:manage", "tests:review"],
  forms: ["team:manage", "certificates:issue", "crm:manage"],
  // Без этой строки navAllowed вернул бы true и экран открылся бы ВСЕМ
  // сотрудникам организации: отсутствие ключа здесь означает «доступно всем».
  intake: ["intake:manage", "crm:manage"],
  functions: ["team:manage", "settings:manage"],
  departments: ["team:manage", "settings:manage"],
  permissions: ["team:manage", "settings:manage"],
  adminOverview: ["settings:manage", "team:manage", "team:view"],
  staff: ["team:view", "team:manage"],
  audit: "audit:view",
  integrations: "settings:manage",
  workspaceSetup: ["team:manage", "settings:manage"],
  sites: ["team:manage", "settings:manage"],
  automations: ["team:manage", "settings:manage"],
  // Шаблоны писем: кто шлёт письма — приём, экзамены, заявки.
  emailTemplates: ["settings:manage", "team:manage", "admission:manage", "tests:manage", "crm:manage", "certificates:issue", "mailing:manage"],
  eventSite: "site:manage",
  siteRequests: ["site:manage", "mailing:manage"],
  broadcasts: "mailing:manage",
};

/**
 * Разделы, которые платформа открывает организации отдельно: сайт мероприятия
 * есть не у всех, а рассылка идёт с общего ящика. Пока раздела нет в
 * platformEnabledScreens, он закрыт так же, как закрытый платформой.
 */
export const OPT_IN_SCREENS = new Set(["eventSite", "siteRequests", "broadcasts"]);

/**
 * Модули организации, которые владелец может выключить целиком.
 * Выключенный модуль отнимает свои права у ВСЕХ, включая роли.
 */
export const ORG_MODULES: { key: string; label: string; description: string; permissions: PermissionKey[]; screens: string[] }[] = [
  { key: "mod_edu", label: "Обучение и расписание", description: "Занятия, абонементы, зарплаты", permissions: ["edu:schedule", "edu:payroll"], screens: ["schedule", "subscriptions", "payroll"] },
  { key: "mod_tests", label: "Тесты и экзамены", description: "Тесты, прокторинг, вступительный срез", permissions: ["tests:read", "tests:manage", "tests:review", "certificates:issue", "placement:manage"], screens: ["exams"] },
  { key: "mod_admission", label: "Поступающие", description: "Карточки поступающих, психологическая диагностика, направления на тест", permissions: ["admission:manage", "psych:conduct", "psych:view"], screens: ["admissions"] },
  { key: "mod_crm", label: "CRM и продажи", description: "Контакты, сделки, воронки", permissions: ["crm:read", "crm:manage"], screens: ["crm"] },
  { key: "mod_tickets", label: "Заявки и билеты", description: "Конструктор заявок, QR-билеты, проверка на входе", permissions: ["tickets:check"], screens: ["forms", "tickets"] },
  { key: "mod_intake", label: "Приём и бронирование", description: "Заявки с внешних сайтов, занимаемые ресурсы, брони", permissions: ["intake:manage"], screens: ["intake"] },
  { key: "mod_files", label: "Документы школы", description: "Папки, сбор документов у сотрудников, сроки и аналитика", permissions: ["files:manage"], screens: ["schoolDocs"] },
  { key: "mod_event", label: "Мероприятие", description: "Сайт мероприятия, подписчики и рассылки", permissions: ["site:manage", "mailing:manage"], screens: ["eventSite", "siteRequests", "broadcasts"] },
  { key: "mod_docs", label: "Документы и таблицы", description: "Совместные документы и таблицы", permissions: ["docs:use", "sheets:use"], screens: ["docs", "sheets"] },
];

/**
 * Старые формы прав → новые строки.
 *
 * Понимает всё, что успело накопиться: массив строк, булевы `canX` и матрицу
 * модулей. Из матрицы переносим честно: только «просмотр» → право на чтение,
 * «редактирование» или «выполнение» → право на управление. Прежняя проверка
 * схлопывала их и по одной галочке «чтение» открывала полный доступ к пункту.
 */
export function migrateLegacyPermissions(raw: {
  permissions?: unknown;
  customPermissions?: unknown;
}): PermissionKey[] {
  const out = new Set<PermissionKey>();

  // Форма 1: массив строк — уже нужный формат.
  if (Array.isArray(raw.permissions)) {
    for (const p of raw.permissions) if (isPermissionKey(p)) out.add(p);
  }

  // Форма 2: булевы флаги RolePermissions.
  if (raw.permissions && typeof raw.permissions === "object" && !Array.isArray(raw.permissions)) {
    const b = raw.permissions as Record<string, boolean>;
    if (b.canCreateTests) { out.add("tests:read"); out.add("tests:manage"); }
    if (b.canReviewSubmissions) { out.add("tests:read"); out.add("tests:review"); }
    if (b.canManageSchedule) out.add("edu:schedule");
    if (b.canViewFinancials) out.add("edu:payroll");
    if (b.canManageUsers) out.add("team:manage");
    if (b.canManageOrganization) out.add("settings:manage");
    if (b.canViewAnalytics) out.add("crm:read");
  }

  // Форма 3: матрица модулей mod_* с view/edit/execute.
  if (Array.isArray(raw.customPermissions)) {
    const MOD_MAP: Record<string, { read: PermissionKey[]; manage: PermissionKey[] }> = {
      mod_crm: { read: ["crm:read"], manage: ["crm:read", "crm:manage"] },
      mod_admissions: { read: ["crm:read"], manage: ["crm:read", "crm:manage", "edu:schedule"] },
      mod_proctoring: { read: ["tests:read"], manage: ["tests:read", "tests:review", "tests:manage"] },
      mod_certificates: { read: [], manage: ["certificates:issue"] },
      mod_payroll: { read: ["edu:schedule"], manage: ["edu:schedule", "edu:payroll"] },
      mod_settings: { read: [], manage: ["team:manage", "settings:manage"] },
    };
    for (const m of raw.customPermissions as any[]) {
      const map = MOD_MAP[String(m?.moduleId || "")];
      if (!map) continue;
      const keys = (m.canEdit || m.canExecute) ? map.manage : (m.canView ? map.read : []);
      for (const k of keys) out.add(k);
    }
  }

  return [...out];
}

/**
 * Итоговый набор прав сотрудника — единственная точка принятия решения.
 *
 * Порядок: владелец получает всё; остальным складываются права должности и
 * персональные; затем вычитается то, что организация выключила целиком.
 * Выключенный модуль сильнее любой роли — иначе тумблер «скрыть CRM для всех»
 * не работал бы для администратора отдела.
 */
export function resolvePermissions(input: {
  role?: unknown;
  permissions?: unknown;
  customPermissions?: unknown;
  /** Права должности сотрудника (документ custom_roles). */
  rolePermissions?: unknown;
  /** Отключённые организацией модули (ключи ORG_MODULES). */
  disabledModules?: unknown;
}): Set<PermissionKey> {
  const granted = new Set<PermissionKey>();

  if (hasFullAccess(input.role)) {
    for (const k of ALL_PERMISSION_KEYS) granted.add(k);
  } else {
    for (const p of migrateLegacyPermissions(input)) granted.add(p);
    if (Array.isArray(input.rolePermissions)) {
      for (const p of input.rolePermissions) if (isPermissionKey(p)) granted.add(p);
    }
  }

  const disabled = Array.isArray(input.disabledModules) ? input.disabledModules.map(String) : [];
  if (disabled.length) {
    for (const mod of ORG_MODULES) {
      if (!disabled.includes(mod.key)) continue;
      for (const p of mod.permissions) granted.delete(p);
    }
  }
  return granted;
}

/** Проверка одного пункта меню против набора прав. */
export function navAllowed(
  navKey: string,
  granted: Set<PermissionKey>,
  disabledScreens?: string[] | null,
): boolean {
  // Экран, выключенный суперадмином, недоступен независимо от прав — кроме
  // тех, что выключать нельзя (дашборд: иначе воркспейс без единой ссылки).
  if (Array.isArray(disabledScreens) && disabledScreens.includes(navKey)
      && !NON_HIDEABLE_SCREENS.has(navKey)) {
    return false;
  }
  const need = NAV_PERMISSION[navKey];
  if (need === null || need === undefined) return true;
  return Array.isArray(need) ? need.some(p => granted.has(p)) : granted.has(need);
}

// ── Три слоя видимости: платформа → организация → сотрудник ──────────────

export const normalizeTenantStatus = (raw: unknown): "active" | "suspended" =>
  /^suspended$/i.test(String(raw ?? "").trim()) ? "suspended" : "active";

export interface TenantScreenFlags {
  /** Закрыто платформой (суперадмин). Организация этого не видит нигде и включить не может. */
  platformDisabledScreens?: unknown;
  /** Открытые этой организации разделы из OPT_IN_SCREENS. */
  platformEnabledScreens?: unknown;
  /** Скрыто самой организацией — из того, что платформа ей открыла. */
  disabledScreens?: unknown;
  /** Модули, скрытые организацией целиком (ключи ORG_MODULES). */
  disabledModules?: unknown;
}
const asList = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);

/** Всё, что закрыто платформой: явно и неоткрытые разделы «по запросу». */
export function platformClosedScreens(t: TenantScreenFlags | null | undefined): string[] {
  const on = new Set(asList(t?.platformEnabledScreens));
  return [...new Set([...asList(t?.platformDisabledScreens), ...[...OPT_IN_SCREENS].filter(k => !on.has(k))])];
}

/**
 * Экраны, закрытые для организации: платформой ∪ организацией ∪ модулями.
 * Раньше суперадмин и владелец писали ОДНО поле, и владелец мог отменить
 * запрет платформы одной галочкой.
 */
export function effectiveDisabledScreens(t: TenantScreenFlags): Set<string> {
  const out = new Set<string>([...platformClosedScreens(t), ...asList(t.disabledScreens)]);
  const mods = asList(t.disabledModules);
  for (const m of ORG_MODULES) if (mods.includes(m.key)) for (const sc of m.screens) out.add(sc);
  for (const k of NON_HIDEABLE_SCREENS) out.delete(k);
  return out;
}

export type ScreenHiddenBy = "platform" | "org" | "module" | "permission";

/** Что сотрудник реально увидит в меню — и почему не видит остальное. */
export function resolveScreens(i: TenantScreenFlags & { granted: Set<PermissionKey> }): {
  visible: string[]; hiddenBy: Record<string, ScreenHiddenBy>;
} {
  const platform = new Set(platformClosedScreens(i));
  const org = new Set(asList(i.disabledScreens));
  const mods = asList(i.disabledModules);
  const byModule = new Set<string>();
  for (const m of ORG_MODULES) if (mods.includes(m.key)) for (const sc of m.screens) byModule.add(sc);

  const visible: string[] = [];
  const hiddenBy: Record<string, ScreenHiddenBy> = {};
  for (const sc of WORKSPACE_SCREENS) {
    const k = sc.key;
    const locked = NON_HIDEABLE_SCREENS.has(k);
    if (!locked && platform.has(k)) { hiddenBy[k] = "platform"; continue; }
    if (!locked && org.has(k)) { hiddenBy[k] = "org"; continue; }
    if (!locked && byModule.has(k)) { hiddenBy[k] = "module"; continue; }
    if (!navAllowed(k, i.granted)) { hiddenBy[k] = "permission"; continue; }
    visible.push(k);
  }
  return { visible, hiddenBy };
}

export const screenVisible = (navKey: string, t: TenantScreenFlags, granted: Set<PermissionKey>): boolean =>
  !effectiveDisabledScreens(t).has(navKey) && navAllowed(navKey, granted);
