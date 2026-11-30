
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Подставить значения в {{ключ}}; незаполненное остаётся пустой чертой. */
export function fillTemplateVars(html: string, values: Record<string, string>): string {
  return html.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_m, key: string) => {
    const v = (values[key] || '').trim();
    return v ? esc(v) : '__________';
  });
}
