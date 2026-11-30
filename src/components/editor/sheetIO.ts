/**
 * Excel ⇄ таблица на сайте (FortuneSheet). Переходят: значения, формулы,
 * форматы чисел и дат, жирный/курсив/подчёркнутый/зачёркнутый, шрифт и
 * размер, цвета текста и заливки, выравнивание, перенос, объединённые
 * ячейки, ширина столбцов и высота строк, закреплённые строки/столбцы.
 * exceljs грузится только здесь.
 */

export interface FsCell {
  v?: string | number | boolean; m?: string | number; f?: string;
  ct?: { fa?: string; t?: string };
  bl?: number; it?: number; un?: number; cl?: number; fs?: number; ff?: string | number; fc?: string; bg?: string;
  ht?: number; vt?: number; tb?: string;
  mc?: { r: number; c: number; rs?: number; cs?: number };
}
export interface FsSheet {
  name: string; id?: string; order?: number; status?: number;
  celldata?: { r: number; c: number; v: FsCell | null }[];
  data?: (FsCell | null)[][];
  config?: { merge?: Record<string, { r: number; c: number; rs: number; cs: number }>; columnlen?: Record<string, number>; rowlen?: Record<string, number> };
  frozen?: { type: "row" | "column" | "both" | "rangeRow" | "rangeColumn" | "rangeBoth"; range?: { row_focus: number; column_focus: number } };
  row?: number; column?: number;
}

const EXCEL_EPOCH = Date.UTC(1899, 11, 30);
const toSerial = (d: Date) => (d.getTime() - EXCEL_EPOCH) / 86_400_000;
const fromSerial = (n: number) => new Date(EXCEL_EPOCH + n * 86_400_000);
const argbToHex = (a?: string) => (a && /^[0-9a-f]{8}$/i.test(a) ? `#${a.slice(2).toLowerCase()}` : a && /^[0-9a-f]{6}$/i.test(a) ? `#${a.toLowerCase()}` : undefined);
const hexToArgb = (h?: string) => { const m = String(h || "").match(/^#?([0-9a-f]{6})$/i); return m ? `FF${m[1].toUpperCase()}` : undefined; };
const pxFromChars = (w: number) => Math.round(w * 7 + 5);
const charsFromPx = (px: number) => Math.max(1, Math.round(((px - 5) / 7) * 100) / 100);
const fmtDate = (d: Date) => `${String(d.getUTCDate()).padStart(2, "0")}.${String(d.getUTCMonth() + 1).padStart(2, "0")}.${d.getUTCFullYear()}`;

const H_IN: Record<string, number> = { center: 0, centerContinuous: 0, left: 1, right: 2 };
const V_IN: Record<string, number> = { middle: 0, top: 1, bottom: 2 };
const H_OUT = ["center", "left", "right"] as const;
const V_OUT = ["middle", "top", "bottom"] as const;

/** Текст ячейки Excel (обычный, «богатый», ссылка, ошибка). */
function plain(v: any): string {
  if (v == null) return "";
  if (typeof v === "object") {
    if (Array.isArray(v.richText)) return v.richText.map((t: any) => t.text).join("");
    if ("text" in v) return String(v.text);
    if ("error" in v) return String(v.error);
  }
  return String(v);
}

export async function xlsxToSheets(buf: ArrayBuffer): Promise<FsSheet[]> {
  const mod: any = await import("exceljs");
  const ExcelJS = mod.default || mod;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const out: FsSheet[] = [];
  wb.eachSheet((ws: any, i: number) => {
    const celldata: NonNullable<FsSheet["celldata"]> = [];
    let maxR = 0, maxC = 0;
    ws.eachRow({ includeEmpty: false }, (row: any, rn: number) => {
      row.eachCell({ includeEmpty: false }, (cell: any, cn: number) => {
        const r = rn - 1, c = cn - 1;
        if (cell.isMerged && cell.master && cell.master.address !== cell.address) return;
        const v: FsCell = {};
        const raw = cell.value;
        const numFmt = cell.numFmt || cell.style?.numFmt;
        if (raw && typeof raw === "object" && "formula" in raw) {
          v.f = `=${raw.formula}`;
          const res = raw.result;
          if (res instanceof Date) { v.v = toSerial(res); v.m = fmtDate(res); v.ct = { fa: numFmt || "dd.mm.yyyy", t: "d" }; }
          else if (typeof res === "number") { v.v = res; v.m = String(res); v.ct = { fa: numFmt || "General", t: "n" }; }
          else if (res != null) { v.v = plain(res); v.m = plain(res); v.ct = { fa: "General", t: "g" }; }
        } else if (raw && typeof raw === "object" && "sharedFormula" in raw) {
          v.v = typeof raw.result === "number" ? raw.result : plain(raw.result); v.m = String(v.v ?? "");
        } else if (raw instanceof Date) {
          v.v = toSerial(raw); v.m = fmtDate(raw); v.ct = { fa: numFmt || "dd.mm.yyyy", t: "d" };
        } else if (typeof raw === "number") {
          v.v = raw; v.m = String(raw); v.ct = { fa: numFmt || "General", t: "n" };
        } else if (typeof raw === "boolean") {
          v.v = raw; v.m = raw ? "TRUE" : "FALSE"; v.ct = { fa: "General", t: "b" };
        } else {
          const t = plain(raw); v.v = t; v.m = t; v.ct = { fa: "@", t: "s" };
        }
        const font = cell.font || {};
        if (font.bold) v.bl = 1;
        if (font.italic) v.it = 1;
        if (font.underline) v.un = 1;
        if (font.strike) v.cl = 1;
        if (font.size) v.fs = Number(font.size);
        if (font.name) v.ff = String(font.name);
        const fc = argbToHex(font.color?.argb); if (fc && fc !== "#000000") v.fc = fc;
        const fill = cell.fill;
        if (fill?.type === "pattern" && fill.pattern === "solid") { const bg = argbToHex(fill.fgColor?.argb); if (bg) v.bg = bg; }
        const al = cell.alignment || {};
        if (al.horizontal && H_IN[al.horizontal] !== undefined) v.ht = H_IN[al.horizontal];
        if (al.vertical && V_IN[al.vertical] !== undefined) v.vt = V_IN[al.vertical];
        if (al.wrapText) v.tb = "2";
        celldata.push({ r, c, v });
        maxR = Math.max(maxR, r); maxC = Math.max(maxC, c);
      });
    });
    const config: NonNullable<FsSheet["config"]> = { merge: {}, columnlen: {}, rowlen: {} };
    for (const range of (ws.model?.merges || []) as string[]) {
      const m = range.match(/^([A-Z]+)(\d+):([A-Z]+)(\d+)$/);
      if (!m) continue;
      const c0 = colIndex(m[1]), r0 = Number(m[2]) - 1, c1 = colIndex(m[3]), r1 = Number(m[4]) - 1;
      const mc = { r: r0, c: c0, rs: r1 - r0 + 1, cs: c1 - c0 + 1 };
      config.merge![`${r0}_${c0}`] = mc;
      const master = celldata.find(x => x.r === r0 && x.c === c0);
      if (master?.v) master.v.mc = mc; else celldata.push({ r: r0, c: c0, v: { mc } });
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) if (r !== r0 || c !== c0) celldata.push({ r, c, v: { mc: { r: r0, c: c0 } } });
    }
    (ws.columns || []).forEach((col: any, ci: number) => { if (col?.width) config.columnlen![String(ci)] = pxFromChars(col.width); });
    ws.eachRow({ includeEmpty: true }, (row: any, rn: number) => { if (row.height) config.rowlen![String(rn - 1)] = Math.round((row.height * 4) / 3); });
    const view = (ws.views || [])[0];
    const sheet: FsSheet = { name: String(ws.name || `Лист${i}`), order: out.length, status: out.length ? 0 : 1, celldata, config, row: Math.max(60, maxR + 20), column: Math.max(26, maxC + 5) };
    if (view?.state === "frozen" && (view.xSplit || view.ySplit)) {
      sheet.frozen = { type: "rangeBoth", range: { row_focus: Math.max(0, (view.ySplit || 0) - 1), column_focus: Math.max(0, (view.xSplit || 0) - 1) } };
      if (!view.xSplit) sheet.frozen = { type: "rangeRow", range: { row_focus: view.ySplit - 1, column_focus: 0 } };
      if (!view.ySplit) sheet.frozen = { type: "rangeColumn", range: { row_focus: 0, column_focus: view.xSplit - 1 } };
    }
    out.push(sheet);
  });
  return out.length ? out : [emptySheet()];
}

export const emptySheet = (name = "Лист1"): FsSheet => ({ name, order: 0, status: 1, celldata: [], config: {}, row: 60, column: 26 });

export function csvToSheets(text: string): FsSheet[] {
  const rows = parseCsv(text);
  const celldata: NonNullable<FsSheet["celldata"]> = [];
  rows.forEach((row, r) => row.forEach((t, c) => {
    if (t === "") return;
    const n = Number(t.replace(",", "."));
    celldata.push({ r, c, v: /^-?\d+([.,]\d+)?$/.test(t) && Number.isFinite(n) ? { v: n, m: t, ct: { fa: "General", t: "n" } } : { v: t, m: t, ct: { fa: "@", t: "s" } } });
  }));
  return [{ ...emptySheet(), celldata, row: Math.max(60, rows.length + 20) }];
}

function parseCsv(text: string): string[][] {
  const sep = (text.split("\n")[0].match(/;/g) || []).length > (text.split("\n")[0].match(/,/g) || []).length ? ";" : ",";
  const out: string[][] = []; let row: string[] = []; let cur = ""; let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; continue; }
    if (ch === '"') q = true;
    else if (ch === sep) { row.push(cur); cur = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && text[i + 1] === "\n") i++; row.push(cur); out.push(row); row = []; cur = ""; }
    else cur += ch;
  }
  if (cur || row.length) { row.push(cur); out.push(row); }
  return out;
}

export function colIndex(letters: string): number { let n = 0; for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; }

/** Ячейки листа — из celldata или из матрицы data (FortuneSheet отдаёт data после правки). */
export function cellsOf(s: FsSheet): { r: number; c: number; v: FsCell }[] {
  if (s.data?.length) {
    const out: { r: number; c: number; v: FsCell }[] = [];
    s.data.forEach((row, r) => row?.forEach((v, c) => { if (v && (v.v !== undefined || v.f || v.mc || v.bg)) out.push({ r, c, v }); }));
    return out;
  }
  return (s.celldata || []).filter(x => x.v).map(x => ({ r: x.r, c: x.c, v: x.v! }));
}

/**
 * Листы в одном виде — ячейки списком (celldata), без матрицы data.
 * FortuneSheet после правки отдаёт матрицу и пустой список, а при создании
 * читает список: без приведения таблица открылась бы пустой. Заодно
 * черновик становится в разы меньше.
 */
export function normalizeSheets(sheets: FsSheet[]): FsSheet[] {
  return sheets.map(s => {
    const { data: _drop, ...rest } = s as FsSheet & Record<string, unknown>;
    const keep: FsSheet = { name: s.name, id: s.id, order: s.order, status: s.status, config: s.config, frozen: s.frozen, row: s.row, column: s.column, celldata: cellsOf(s) };
    void rest;
    return JSON.parse(JSON.stringify(keep));
  });
}

export async function sheetsToXlsx(sheets: FsSheet[]): Promise<Blob> {
  const mod: any = await import("exceljs");
  const ExcelJS = mod.default || mod;
  const wb = new ExcelJS.Workbook();
  const used = new Set<string>();
  for (const s of [...sheets].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))) {
    let name = String(s.name || "Лист").replace(/[\\/*?:[\]]/g, " ").slice(0, 31) || "Лист";
    while (used.has(name.toLowerCase())) name = `${name.slice(0, 28)} ${used.size + 1}`;
    used.add(name.toLowerCase());
    const ws = wb.addWorksheet(name);
    for (const { r, c, v } of cellsOf(s)) {
      if (v.mc && (v.mc.r !== r || v.mc.c !== c)) continue;
      const cell = ws.getCell(r + 1, c + 1);
      const t = v.ct?.t;
      if (v.f) cell.value = { formula: v.f.replace(/^=/, ""), result: t === "d" && typeof v.v === "number" ? fromSerial(v.v) : v.v };
      else if (t === "d" && typeof v.v === "number") cell.value = fromSerial(v.v);
      else if (v.v !== undefined && v.v !== null && v.v !== "") cell.value = typeof v.v === "string" && t !== "s" && t !== "g" && /^-?\d+(\.\d+)?$/.test(v.v) ? Number(v.v) : v.v;
      if (v.ct?.fa && v.ct.fa !== "General" && v.ct.fa !== "@") cell.numFmt = v.ct.fa;
      const font: Record<string, unknown> = {};
      if (v.bl) font.bold = true;
      if (v.it) font.italic = true;
      if (v.un) font.underline = true;
      if (v.cl) font.strike = true;
      if (v.fs) font.size = Number(v.fs);
      if (typeof v.ff === "string" && v.ff) font.name = v.ff;
      const fc = hexToArgb(v.fc); if (fc && fc !== "FF000000") font.color = { argb: fc };
      if (Object.keys(font).length) cell.font = font;
      const bg = hexToArgb(v.bg); if (bg) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: bg } };
      const al: Record<string, unknown> = {};
      if (v.ht !== undefined && H_OUT[v.ht]) al.horizontal = H_OUT[v.ht];
      if (v.vt !== undefined && V_OUT[v.vt]) al.vertical = V_OUT[v.vt];
      if (v.tb === "2") al.wrapText = true;
      if (Object.keys(al).length) cell.alignment = al;
    }
    for (const m of Object.values(s.config?.merge || {})) if (m.rs > 1 || m.cs > 1) { try { ws.mergeCells(m.r + 1, m.c + 1, m.r + m.rs, m.c + m.cs); } catch { /* пересечение — пропустим */ } }
    for (const [ci, px] of Object.entries(s.config?.columnlen || {})) ws.getColumn(Number(ci) + 1).width = charsFromPx(Number(px));
    for (const [ri, px] of Object.entries(s.config?.rowlen || {})) ws.getRow(Number(ri) + 1).height = Math.round((Number(px) * 3) / 4);
    const fr = s.frozen?.range;
    if (s.frozen && fr) {
      const ySplit = /row|both/i.test(s.frozen.type) ? fr.row_focus + 1 : 0;
      const xSplit = /column|both/i.test(s.frozen.type) ? fr.column_focus + 1 : 0;
      if (xSplit || ySplit) ws.views = [{ state: "frozen", xSplit, ySplit }];
    }
  }
  if (!wb.worksheets.length) wb.addWorksheet("Лист1");
  const buf = await wb.xlsx.writeBuffer();
  return new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

export function sheetsToCsv(sheets: FsSheet[]): string {
  const s = [...sheets].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))[0];
  if (!s) return "";
  const grid: string[][] = [];
  for (const { r, c, v } of cellsOf(s)) { (grid[r] ||= [])[c] = String(v.m ?? v.v ?? ""); }
  return Array.from(grid, row => Array.from(row || [], x => { const t = x ?? ""; return /[",;\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; }).join(",")).join("\n");
}
