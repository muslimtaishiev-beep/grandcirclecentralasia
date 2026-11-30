import { Extension } from "@tiptap/core";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { DocComment } from "../../shared/docComments";
import { resolveAnchor, textIndex } from "./anchors";

/**
 * Подсветка комментариев поверх текста. Текст документа не меняется:
 * подсветка — декорации, их положение ищется по цитате и дальше
 * сдвигается вместе с правками.
 */
export type MarkedComment = Pick<DocComment, "id" | "anchor" | "type" | "resolved">;
interface CState { deco: DecorationSet; lost: Set<string>; active: string | null; list: MarkedComment[] }

export const commentsKey = new PluginKey<CState>("docComments");

function build(state: EditorState, list: MarkedComment[], active: string | null): CState {
  const ix = textIndex(state.doc);
  const decos: Decoration[] = []; const lost = new Set<string>();
  for (const c of list) {
    if (!c.anchor || c.anchor.kind !== "text" || c.resolved) continue;
    const r = resolveAnchor(ix, c.anchor);
    if (!r) { lost.add(c.id); continue; }
    decos.push(Decoration.inline(r.from, r.to, { class: `dc-mark dc-${c.type}${c.id === active ? " dc-active" : ""}`, "data-comment": c.id }, { id: c.id }));
  }
  return { deco: DecorationSet.create(state.doc, decos), lost, active, list };
}

export interface CommentsOptions { onActivate: (id: string | null) => void }

export const CommentHighlights = Extension.create<CommentsOptions>({
  name: "commentHighlights",
  addOptions() { return { onActivate: () => {} }; },
  addProseMirrorPlugins() {
    const ext = this;
    return [new Plugin<CState>({
      key: commentsKey,
      state: {
        init: () => ({ deco: DecorationSet.empty, lost: new Set(), active: null, list: [] }),
        apply(tr, prev, _old, state) {
          const meta = tr.getMeta(commentsKey) as { list?: MarkedComment[]; active?: string | null } | undefined;
          if (meta) return build(state, meta.list ?? prev.list, meta.active === undefined ? prev.active : meta.active);
          return tr.docChanged ? { ...prev, deco: prev.deco.map(tr.mapping, tr.doc) } : prev;
        },
      },
      props: {
        decorations: state => commentsKey.getState(state)?.deco,
        handleClick(view, pos) {
          const st = commentsKey.getState(view.state);
          const hit = st?.deco.find(pos, pos).find(d => d.spec?.id);
          if (hit) ext.options.onActivate(hit.spec.id as string);
          return false;
        },
      },
    })];
  },
});
