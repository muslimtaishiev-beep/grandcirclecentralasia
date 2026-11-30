import StarterKit from "@tiptap/starter-kit";
import { TableKit } from "@tiptap/extension-table";
import { TextStyleKit } from "@tiptap/extension-text-style";
import { TextAlign } from "@tiptap/extension-text-align";
import { Highlight } from "@tiptap/extension-highlight";
import { Image } from "@tiptap/extension-image";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { Placeholder } from "@tiptap/extensions";
import type { AnyExtension } from "@tiptap/core";
import { CommentHighlights, type CommentsOptions } from "./commentsExt";

/** Картинка с шириной (тянется мышью в редакторе не нужна — ширина из Word или 100%). */
const SizedImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      width: { default: null, parseHTML: el => el.getAttribute("width") || (el as HTMLElement).style.width?.replace("px", "") || null, renderHTML: a => (a.width ? { width: a.width } : {}) },
    };
  },
}).configure({ allowBase64: true, inline: false });

/**
 * Одни расширения для всего: просмотра, правки, перевода из Word и
 * обратно (схема документа должна совпадать везде).
 */
export function editorExtensions(opts: { placeholder?: string; comments?: CommentsOptions } = {}): AnyExtension[] {
  return [
    StarterKit.configure({ heading: { levels: [1, 2, 3] }, link: { openOnClick: false, autolink: true, HTMLAttributes: { rel: "noopener noreferrer", target: "_blank" } } }),
    TextStyleKit,
    TextAlign.configure({ types: ["heading", "paragraph"] }),
    Highlight.configure({ multicolor: true }),
    SizedImage,
    TableKit.configure({ table: { resizable: true } }),
    TaskList, TaskItem.configure({ nested: true }),
    Placeholder.configure({ placeholder: opts.placeholder || "Начните писать…" }),
    CommentHighlights.configure(opts.comments || { onActivate: () => {} }),
  ];
}
