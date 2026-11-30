import type { JSONContent } from "@tiptap/core";

/**
 * Word ⇄ редактор. Открытие: .docx → HTML (mammoth) → документ редактора.
 * Сохранение: документ редактора → .docx (docx). Текст, заголовки,
 * списки, таблицы, жирный/курсив/подчёркнутый, цвет, выравнивание и
 * картинки переходят; сложная вёрстка Word (колонтитулы, рамки) — упрощается.
 * Библиотеки тяжёлые — грузятся только здесь и только когда нужны.
 */

// ── Word → HTML ────────────────────────────────────────────────────────

const MAX_IMG = 1600;

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => bad(new Error("image")); i.src = src; });
}

/** Большие картинки ужимаем, чтобы документ открывался быстро. */
export async function shrinkImage(dataUrl: string, type = "image/png"): Promise<string> {
  try {
    const img = await loadImage(dataUrl);
    const big = Math.max(img.naturalWidth, img.naturalHeight);
    if (big <= MAX_IMG && dataUrl.length < 500_000) return dataUrl;
    const k = Math.min(1, MAX_IMG / big);
    const c = document.createElement("canvas");
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    const g = c.getContext("2d")!;
    if (type !== "image/png") { g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); }
    g.drawImage(img, 0, 0, c.width, c.height);
    return type === "image/png" && c.width * c.height < 600 * 600 ? c.toDataURL("image/png") : c.toDataURL("image/jpeg", 0.85);
  } catch { return dataUrl; }
}

/**
 * Картинки Word в формате EMF/WMF (векторные, из Windows) браузер не
 * показывает. Рисуем их в SVG (rtf.js) и переводим в PNG — иначе при
 * сохранении они бы пропали из файла.
 */
/**
 * Самая крупная растровая картинка внутри EMF (так Word хранит вставленные
 * фото и сканы): записи STRETCHDIBITS / SETDIBITSTODEVICE / (STRETCH)BITBLT.
 * Возвращает готовый файл картинки (BMP, JPEG или PNG) или null.
 */
export function emfBitmap(bytes: Uint8Array): Blob | null {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Где в записи лежат смещения BITMAPINFO и пикселей.
  const at: Record<number, number> = { 81: 48, 80: 48, 76: 84, 77: 84 };
  let best: { rec: number; bmi: number; cbBmi: number; bits: number; cbBits: number } | null = null;
  for (let off = 0; off + 8 <= bytes.length;) {
    const type = dv.getUint32(off, true); const size = dv.getUint32(off + 4, true);
    if (size < 8 || off + size > bytes.length) break;
    const o = at[type];
    if (o !== undefined && off + o + 16 <= bytes.length) {
      const bmi = dv.getUint32(off + o, true), cbBmi = dv.getUint32(off + o + 4, true), bits = dv.getUint32(off + o + 8, true), cbBits = dv.getUint32(off + o + 12, true);
      if (cbBmi >= 40 && cbBits > 0 && bmi + cbBmi <= size && bits + cbBits <= size && (!best || cbBits > best.cbBits)) best = { rec: off, bmi, cbBmi, bits, cbBits };
    }
    if (type === 14) break; // EMR_EOF
    off += size;
  }
  if (!best) return null;
  const info = bytes.subarray(best.rec + best.bmi, best.rec + best.bmi + best.cbBmi);
  const pixels = bytes.subarray(best.rec + best.bits, best.rec + best.bits + best.cbBits);
  const compression = new DataView(info.buffer, info.byteOffset, info.byteLength).getUint32(16, true);
  // BI_JPEG / BI_PNG — внутри уже готовый файл.
  if (compression === 4) return new Blob([pixels.slice()], { type: "image/jpeg" });
  if (compression === 5) return new Blob([pixels.slice()], { type: "image/png" });
  const head = new Uint8Array(14); const h = new DataView(head.buffer);
  h.setUint8(0, 0x42); h.setUint8(1, 0x4d);
  h.setUint32(2, 14 + info.length + pixels.length, true);
  h.setUint32(10, 14 + info.length, true);
  return new Blob([head, info.slice(), pixels.slice()], { type: "image/bmp" });
}

async function blobToPng(blob: Blob): Promise<string | null> {
  const url = URL.createObjectURL(blob);
  try {
    const img = await loadImage(url);
    const k = Math.min(1, MAX_IMG / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
    const g = c.getContext("2d")!; g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(img, 0, 0, c.width, c.height);
    return c.width * c.height > 400 * 400 ? c.toDataURL("image/jpeg", 0.88) : c.toDataURL("image/png");
  } catch { return null; } finally { URL.revokeObjectURL(url); }
}

export async function metafileToPng(b64: string, type: string): Promise<string | null> {
  try {
    const bin = atob(b64); const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const dv = new DataView(bytes.buffer);
    let w = 0, h = 0, svg: SVGElement;
    if (/emf/i.test(type)) {
      // Внутри растровая картинка (фото, скан) — берём её как есть.
      const raster = emfBitmap(bytes);
      if (raster) { const png = await blobToPng(raster); if (png) return png; }
      // Заголовок EMF: рамка картинки в пикселях устройства (rclBounds).
      w = dv.getInt32(16, true) - dv.getInt32(8, true); h = dv.getInt32(20, true) - dv.getInt32(12, true);
      if (w <= 0 || h <= 0) return null;
      const mod: any = await import("rtf.js/dist/EMFJS.bundle.js");
      const EMFJS = mod.default || mod; EMFJS.loggingEnabled?.(false);
      svg = new EMFJS.Renderer(bytes.buffer).render({ width: `${w}px`, height: `${h}px`, wExt: w, hExt: h, xExt: w, yExt: h, mapMode: 8 });
    } else {
      // WMF с заголовком «placeable»: размер в логических единицах и дюйм.
      const placeable = dv.getUint32(0, true) === 0x9ac6cdd7;
      if (!placeable) return null;
      const inch = dv.getUint16(14, true) || 1440;
      const lw = dv.getInt16(10, true) - dv.getInt16(6, true); const lh = dv.getInt16(12, true) - dv.getInt16(8, true);
      w = Math.round((lw / inch) * 96); h = Math.round((lh / inch) * 96);
      if (w <= 0 || h <= 0) return null;
      const mod: any = await import("rtf.js/dist/WMFJS.bundle.js");
      const WMFJS = mod.default || mod; WMFJS.loggingEnabled?.(false);
      svg = new WMFJS.Renderer(bytes.buffer).render({ width: `${w}px`, height: `${h}px`, xExt: lw, yExt: lh, mapMode: 8 });
    }
    svg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml" }));
    try {
      const img = await loadImage(url);
      const k = Math.min(1, MAX_IMG / Math.max(w, h));
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
      const g = c.getContext("2d")!; g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
      g.drawImage(img, 0, 0, c.width, c.height);
      return shrinkImage(c.toDataURL("image/png"), "image/png");
    } finally { URL.revokeObjectURL(url); }
  } catch (e) { console.warn("[docx] картинка EMF/WMF не перевелась", e); return null; }
}

const ALIGN: Record<string, string> = { center: "center", right: "right", both: "justify", justify: "justify" };

export async function docxToHtml(buf: ArrayBuffer): Promise<{ html: string; lostImages: number }> {
  const mod: any = await import("mammoth");
  const mammoth = mod.default || mod;
  // Выравнивание абзаца mammoth не переносит — помечаем классом и ставим стиль сами.
  const transformDocument = mammoth.transforms.paragraph((p: any) => {
    const a = ALIGN[String(p.alignment || "")];
    return a && !p.styleName ? { ...p, styleName: `__align_${a}` } : p;
  });
  const r = await mammoth.convertToHtml({ arrayBuffer: buf }, {
    styleMap: ["u => u", "strike => s", "p[style-name='__align_center'] => p.al-center:fresh", "p[style-name='__align_right'] => p.al-right:fresh", "p[style-name='__align_justify'] => p.al-justify:fresh"],
    transformDocument,
    convertImage: mammoth.images.imgElement(async (image: any) => {
      const b64 = await image.readAsBase64String();
      const type = String(image.contentType || "image/png");
      if (/^image\/(png|jpe?g|gif|bmp|webp)$/.test(type)) return { src: await shrinkImage(`data:${type};base64,${b64}`, type) };
      if (/(x-)?(emf|wmf)$/i.test(type)) { const png = await metafileToPng(b64, type); if (png) return { src: png }; }
      // Совсем незнакомый формат — помечаем: файл с такой картинкой править нельзя без потерь.
      return { src: "", alt: `__lost__${type}` };
    }),
  });
  const doc = new DOMParser().parseFromString(`<body>${r.value}</body>`, "text/html");
  doc.querySelectorAll("p[class^='al-']").forEach(p => { const a = p.className.slice(3); p.removeAttribute("class"); (p as HTMLElement).style.textAlign = a; });
  const lost = doc.querySelectorAll("img[src='']").length;
  doc.querySelectorAll("img[src='']").forEach(i => i.remove());
  return { html: doc.body.innerHTML || "<p></p>", lostImages: lost };
}

export const textToHtml = (text: string) =>
  text.split(/\r?\n/).map(l => `<p>${l.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</p>`).join("") || "<p></p>";

// ── Редактор → Word ────────────────────────────────────────────────────

/** Цвет CSS → «RRGGBB» для Word. */
export function hexColor(v: unknown): string | undefined {
  const s = String(v || "").trim();
  let m = s.match(/^#([0-9a-f]{3})$/i);
  if (m) return m[1].split("").map(c => c + c).join("").toUpperCase();
  m = s.match(/^#([0-9a-f]{6})$/i);
  if (m) return m[1].toUpperCase();
  m = s.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (m) return [m[1], m[2], m[3]].map(n => Math.min(255, Number(n)).toString(16).padStart(2, "0")).join("").toUpperCase();
  return undefined;
}

/** Размер шрифта CSS → половинки пункта (так меряет Word). */
export function halfPoints(v: unknown): number | undefined {
  const m = String(v || "").match(/^([\d.]+)\s*(px|pt)?$/);
  if (!m) return undefined;
  const pt = m[2] === "pt" ? Number(m[1]) : Number(m[1]) * 0.75;
  return pt > 0 ? Math.round(pt * 2) : undefined;
}

const PAGE_PX = 624; // ширина текста страницы A4 с полями, в пикселях

export async function docToDocx(json: JSONContent): Promise<Blob> {
  const D = await import("docx");
  const { AlignmentType, BorderStyle, Document, ExternalHyperlink, HeadingLevel, ImageRun, LevelFormat, Packer, Paragraph, ShadingType, Table, TableCell, TableRow, TextRun, WidthType } = D;

  // Размеры картинок узнаём заранее (Word хочет их явно).
  const dims = new Map<string, { w: number; h: number }>();
  const srcs: string[] = [];
  const walk = (n: JSONContent) => { if (n.type === "image" && n.attrs?.src) srcs.push(String(n.attrs.src)); n.content?.forEach(walk); };
  walk(json);
  await Promise.all([...new Set(srcs)].map(async s => { try { const i = await loadImage(s); dims.set(s, { w: i.naturalWidth, h: i.naturalHeight }); } catch { /* пропустим */ } }));

  let listInstance = 0;
  type Block = InstanceType<typeof Paragraph> | InstanceType<typeof Table>;
  const ALIGN_OUT: Record<string, any> = { center: AlignmentType.CENTER, right: AlignmentType.RIGHT, justify: AlignmentType.JUSTIFIED, left: AlignmentType.LEFT };

  const runs = (nodes: JSONContent[] | undefined, base: Record<string, unknown> = {}): any[] => {
    const out: any[] = [];
    for (const n of nodes || []) {
      if (n.type === "hardBreak") { out.push(new TextRun({ text: "", break: 1 })); continue; }
      if (n.type === "image") { const im = imageRun(n); if (im) out.push(im); continue; }
      if (n.type !== "text") continue;
      const o: Record<string, unknown> = { ...base, text: n.text || "" };
      let link: string | null = null;
      for (const m of n.marks || []) {
        if (m.type === "bold") o.bold = true;
        else if (m.type === "italic") o.italics = true;
        else if (m.type === "underline") o.underline = {};
        else if (m.type === "strike") o.strike = true;
        else if (m.type === "code") o.font = "Consolas";
        else if (m.type === "link") link = String(m.attrs?.href || "");
        else if (m.type === "highlight") { const c = hexColor(m.attrs?.color) || "FFF59D"; o.shading = { type: ShadingType.CLEAR, color: "auto", fill: c }; }
        else if (m.type === "textStyle") {
          const c = hexColor(m.attrs?.color); if (c) o.color = c;
          const bg = hexColor(m.attrs?.backgroundColor); if (bg) o.shading = { type: ShadingType.CLEAR, color: "auto", fill: bg };
          const f = String(m.attrs?.fontFamily || "").split(",")[0].replace(/["']/g, "").trim(); if (f) o.font = f;
          const s = halfPoints(m.attrs?.fontSize); if (s) o.size = s;
        }
      }
      if (link && /^(https?:|mailto:)/i.test(link)) out.push(new ExternalHyperlink({ link, children: [new TextRun({ ...o, style: "Hyperlink" } as any)] }));
      else out.push(new TextRun(o as any));
    }
    return out;
  };

  const imageRun = (n: JSONContent) => {
    const src = String(n.attrs?.src || "");
    const m = src.match(/^data:image\/(png|jpe?g|gif|bmp);base64,(.+)$/i);
    const d = dims.get(src);
    if (!m || !d) return null;
    const bin = atob(m[2]); const data = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) data[i] = bin.charCodeAt(i);
    const want = Number(n.attrs?.width) || d.w;
    const w = Math.min(PAGE_PX, want); const h = Math.round(d.h * (w / d.w));
    const type = m[1].toLowerCase() === "jpeg" ? "jpg" : (m[1].toLowerCase() as "png" | "jpg" | "gif" | "bmp");
    return new ImageRun({ type, data, transformation: { width: w, height: h } });
  };

  const para = (n: JSONContent, extra: Record<string, unknown> = {}, base: Record<string, unknown> = {}) =>
    new Paragraph({ children: runs(n.content, base), alignment: ALIGN_OUT[String(n.attrs?.textAlign || "")], ...extra } as any);

  const blocks = (nodes: JSONContent[] | undefined, ctx: { list?: { ref: string; instance: number; level: number }; quote?: boolean } = {}): Block[] => {
    const out: Block[] = [];
    for (const n of nodes || []) {
      const quote = ctx.quote ? { indent: { left: 720 }, border: { left: { style: BorderStyle.SINGLE, size: 12, color: "CBD5E1", space: 8 } } } : {};
      switch (n.type) {
        case "paragraph":
          out.push(para(n, { ...quote, ...(ctx.list ? { numbering: { reference: ctx.list.ref, level: ctx.list.level, instance: ctx.list.instance } } : {}) }));
          break;
        case "heading": {
          const lv = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3][Math.min(2, Math.max(0, Number(n.attrs?.level || 1) - 1))];
          out.push(para(n, { heading: lv }));
          break;
        }
        case "bulletList": case "orderedList": {
          const ref = n.type === "bulletList" ? "bullets" : "numbers";
          const instance = n.type === "orderedList" ? ++listInstance : 0;
          const level = ctx.list ? Math.min(8, ctx.list.level + 1) : 0;
          for (const li of n.content || []) {
            let first = true;
            for (const child of li.content || []) {
              if (child.type === "paragraph") {
                out.push(para(child, first ? { numbering: { reference: ref, level, instance } } : { indent: { left: 720 * (level + 1) } }));
                first = false;
              } else out.push(...blocks([child], { list: { ref, instance, level } }));
            }
          }
          break;
        }
        case "taskList":
          for (const li of n.content || []) {
            const mark = li.attrs?.checked ? "☑ " : "☐ ";
            const [p, ...rest] = li.content || [];
            out.push(new Paragraph({ children: [new TextRun(mark), ...runs(p?.content)] }));
            out.push(...blocks(rest, ctx));
          }
          break;
        case "blockquote": out.push(...blocks(n.content, { ...ctx, quote: true })); break;
        case "codeBlock":
          for (const line of (n.content || []).map(t => t.text || "").join("").split("\n")) out.push(new Paragraph({ children: [new TextRun({ text: line, font: "Consolas", size: 20 })], shading: { type: ShadingType.CLEAR, color: "auto", fill: "F1F5F9" } }));
          break;
        case "horizontalRule":
          out.push(new Paragraph({ children: [], border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: "999999", space: 1 } } }));
          break;
        case "image": { const im = imageRun(n); if (im) out.push(new Paragraph({ children: [im] })); break; }
        case "table": {
          const rows = (n.content || []).map(r => new TableRow({
            children: (r.content || []).map(cell => {
              const inner = blocks(cell.content);
              const bg = hexColor(cell.attrs?.backgroundColor);
              return new TableCell({
                children: inner.length ? inner : [new Paragraph("")],
                columnSpan: Number(cell.attrs?.colspan) > 1 ? Number(cell.attrs.colspan) : undefined,
                rowSpan: Number(cell.attrs?.rowspan) > 1 ? Number(cell.attrs.rowspan) : undefined,
                ...(cell.type === "tableHeader" || bg ? { shading: { type: ShadingType.CLEAR, color: "auto", fill: bg || "F1F5F9" } } : {}),
              } as any);
            }),
          }));
          if (rows.length) out.push(new Table({ rows, width: { size: 100, type: WidthType.PERCENTAGE } }));
          out.push(new Paragraph(""));
          break;
        }
        default:
          if (n.content) out.push(...blocks(n.content, ctx));
      }
    }
    return out;
  };

  const levels = (fmt: any, text: (i: number) => string) => Array.from({ length: 9 }, (_, i) => ({
    level: i, format: fmt, text: text(i), alignment: AlignmentType.LEFT,
    style: { paragraph: { indent: { left: 720 * (i + 1), hanging: 360 } } },
  }));
  const body = blocks(json.content);
  const doc = new Document({
    numbering: {
      config: [
        { reference: "bullets", levels: levels(LevelFormat.BULLET, i => ["•", "◦", "▪"][i % 3]) },
        { reference: "numbers", levels: levels(LevelFormat.DECIMAL, i => `%${i + 1}.`) },
      ],
    },
    styles: { default: { document: { run: { font: "Times New Roman", size: 24 } } } },
    sections: [{ properties: { page: { margin: { top: 1134, bottom: 1134, left: 1418, right: 850 } } }, children: body.length ? body : [new Paragraph("")] }],
  });
  return Packer.toBlob(doc);
}

/** Простой текст из документа (для .txt). */
export function docToText(json: JSONContent): string {
  const out: string[] = [];
  const line = (n: JSONContent): string => (n.content || []).map(c => (c.type === "text" ? c.text || "" : c.type === "hardBreak" ? "\n" : line(c))).join("");
  const walk = (nodes: JSONContent[] | undefined) => {
    for (const n of nodes || []) {
      if (n.type === "paragraph" || n.type === "heading" || n.type === "codeBlock") out.push(line(n));
      else if (n.type === "tableRow") out.push((n.content || []).map(c => (c.content || []).map(line).join(" ")).join("\t"));
      else walk(n.content);
    }
  };
  walk(json.content);
  return out.join("\n");
}
