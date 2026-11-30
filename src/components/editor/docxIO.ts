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

const ALIGN: Record<string, string> = { center: "center", right: "right", both: "justify", justify: "justify" };

export async function docxToHtml(buf: ArrayBuffer): Promise<string> {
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
      // Форматы, которые браузер не покажет (emf/wmf), пропускаем.
      if (!/^image\/(png|jpe?g|gif|bmp|webp)$/.test(type)) return { src: "" };
      return { src: await shrinkImage(`data:${type};base64,${b64}`, type) };
    }),
  });
  const doc = new DOMParser().parseFromString(`<body>${r.value}</body>`, "text/html");
  doc.querySelectorAll("p[class^='al-']").forEach(p => { const a = p.className.slice(3); p.removeAttribute("class"); (p as HTMLElement).style.textAlign = a; });
  doc.querySelectorAll("img[src='']").forEach(i => i.remove());
  return doc.body.innerHTML || "<p></p>";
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
