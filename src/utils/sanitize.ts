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

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const RGB_HSL_COLOR_RE =
  /^(?:rgb|rgba|hsl|hsla)\(\s*[0-9.%\s,/+-]{3,48}\)$/i;
const NAMED_COLOR_RE = /^[a-zA-Z]{3,24}$/;

/**
 * Validates and sanitizes a CSS color value before interpolation into inline styles or SVG attributes.
 * Blocks `;`, `url(...)`, `expression(...)`, quotes, or arbitrary CSS declarations.
 */
export function sanitizeCssColor(color: unknown, fallback = '#3b82f6'): string {
  if (typeof color !== 'string') return fallback;
  const trimmed = color.trim();
  if (!trimmed || trimmed.length > 64) return fallback;
  if (/[;{}()\\"'`]|url\s*\(|expression\s*\(/i.test(trimmed)) {
    // Allow only strict rgb()/rgba()/hsl()/hsla() parens matched below; reject any nested or malicious chars.
    if (!RGB_HSL_COLOR_RE.test(trimmed) || /[;{}\\"'`]|url|expression|var/i.test(trimmed)) {
      return fallback;
    }
  }
  if (
    HEX_COLOR_RE.test(trimmed) ||
    RGB_HSL_COLOR_RE.test(trimmed) ||
    NAMED_COLOR_RE.test(trimmed)
  ) {
    return trimmed;
  }
  return fallback;
}

/**
 * Validates an image/media URL so only safe HTTP(S) or single-slash relative URLs (and optional blob:)
 * are permitted. Strictly rejects `data:`, `;base64,`, `javascript:`, `vbscript:`, `file:`, and `//`.
 */
export function sanitizeImageUrl(
  url: unknown,
  options: { allowBlob?: boolean; baseOrigin?: string } = {}
): string | null {
  if (typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!trimmed || /[\x00-\x1f\x7f\\]/.test(trimmed)) return null;
  if (/^data:/i.test(trimmed) || /;base64,/i.test(trimmed)) return null;
  if (/^(?:javascript|vbscript|file|about|filesystem):/i.test(trimmed)) return null;

  if (options.allowBlob && /^blob:/i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      return parsed.protocol === 'blob:' ? trimmed : null;
    } catch {
      return null;
    }
  }

  // Reject protocol-relative URLs like //evil.com
  if (trimmed.startsWith('//')) return null;

  try {
    const origin = options.baseOrigin || 'http://localhost';
    const parsed = new URL(trimmed, origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return trimmed.startsWith('/') ? trimmed : parsed.href;
  } catch {
    return null;
  }
}

const FORMULA_TRIGGER_RE = /^[\s]*[=+\-@\t\r]/;
const SAFE_NEGATIVE_NUM_RE = /^-\d+(?:\.\d+)?$/;

/**
 * RFC-4180 CSV cell formatter with CWE-1236 formula injection neutralization.
 */
export function escapeCsvCell(value: unknown, options: { allowNegativeNumber?: boolean } = {}): string {
  const raw = value === null || value === undefined ? '' : String(value);
  let safe = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (
    FORMULA_TRIGGER_RE.test(safe) &&
    !(options.allowNegativeNumber && SAFE_NEGATIVE_NUM_RE.test(safe.trim()))
  ) {
    safe = `'${safe}`;
  }
  return `"${safe.replace(/"/g, '""')}"`;
}
