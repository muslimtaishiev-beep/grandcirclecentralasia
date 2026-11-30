import type { DocBlock } from '../../types/collab';
import { cleanDocHtml } from '../../lib/docHtml';

/**
 * Старый формат «Документов» (блоки) → HTML для нового редактора.
 * Подряд идущие пункты списка собираются в один список; оформление блока
 * (выравнивание, цвет, шрифт, размер) переносится стилем.
 */
const attr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

function styleOf(b: DocBlock): string {
  const st: string[] = [];
  if (b.align && b.align !== 'left') st.push(`text-align:${b.align}`);
  return st.length ? ` style="${attr(st.join(';'))}"` : '';
}

/** Оформление текста блока (цвет, фон, шрифт, размер) — обёрткой span. */
function inner(b: DocBlock): string {
  let html = cleanDocHtml(b.content || '');
  const st: string[] = [];
  if (b.textColor) st.push(`color:${b.textColor}`);
  if (b.bgColor && b.bgColor !== 'transparent') st.push(`background-color:${b.bgColor}`);
  if (b.fontFamily) st.push(`font-family:${b.fontFamily}`);
  if (b.fontSizePx) st.push(`font-size:${Math.round(b.fontSizePx * 0.75)}pt`);
  if (st.length && html) html = `<span style="${attr(st.join(';'))}">${html}</span>`;
  if (b.isBold && html) html = `<strong>${html}</strong>`;
  if (b.isItalic && html) html = `<em>${html}</em>`;
  if (b.isUnderline && html) html = `<u>${html}</u>`;
  return html;
}

export function blocksToHtml(blocks: DocBlock[]): string {
  const out: string[] = [];
  let list: { tag: 'ul' | 'ol' | 'task'; items: string[] } | null = null;
  const flush = () => {
    if (!list) return;
    out.push(list.tag === 'task' ? `<ul data-type="taskList">${list.items.join('')}</ul>` : `<${list.tag}>${list.items.join('')}</${list.tag}>`);
    list = null;
  };
  for (const b of blocks || []) {
    const kind = b.type === 'bullet_list' ? 'ul' : b.type === 'numbered_list' ? 'ol' : b.type === 'todo_list' ? 'task' : null;
    if (kind) {
      if (!list || list.tag !== kind) { flush(); list = { tag: kind, items: [] }; }
      list.items.push(kind === 'task'
        ? `<li data-type="taskItem" data-checked="${b.checked ? 'true' : 'false'}"><p${styleOf(b)}>${inner(b)}</p></li>`
        : `<li><p${styleOf(b)}>${inner(b)}</p></li>`);
      continue;
    }
    flush();
    switch (b.type) {
      case 'heading_1': out.push(`<h1${styleOf(b)}>${inner(b)}</h1>`); break;
      case 'heading_2': out.push(`<h2${styleOf(b)}>${inner(b)}</h2>`); break;
      case 'heading_3': out.push(`<h3${styleOf(b)}>${inner(b)}</h3>`); break;
      case 'quote': case 'callout': out.push(`<blockquote><p${styleOf(b)}>${inner(b)}</p></blockquote>`); break;
      case 'code_block': out.push(`<pre><code>${(b.content || '').replace(/<[^>]*>/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;')}</code></pre>`); break;
      case 'divider': out.push('<hr>'); break;
      case 'image': { const src = b.imageUrl || b.content || ''; if (/^(data:image\/|https?:\/\/)/.test(src)) out.push(`<img src="${attr(src)}">`); break; }
      default: out.push(`<p${styleOf(b)}>${inner(b)}</p>`);
    }
  }
  flush();
  return out.join('') || '<p></p>';
}
