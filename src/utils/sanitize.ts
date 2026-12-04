const HTML_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
};

const HTML_ESCAPE_RE = /[&<>"']/g;

/**
 * Escapes HTML special characters (`&`, `<`, `>`, `"`, `'`) so user-controlled
 * strings render as literal text inside HTML templates without executing scripts.
 */
export function escapeHtml(str: string): string {
  if (!str) return '';
  return String(str).replace(HTML_ESCAPE_RE, (ch) => HTML_ESCAPE_MAP[ch]);
}
