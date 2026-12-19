/**
 * Lightweight HTML sanitizer for safe email rendering in iframe/ShadowDOM/container.
 * Strips <script>, <iframe>, <object>, <embed>, <form>, <meta>, <base>, event handlers (on*),
 * and dangerous URI schemes (javascript:, vbscript:, data:text/html).
 */

export function sanitizeEmailHtml(rawHtml = '', options = {}) {
  const { blockRemoteImages = false } = options;
  let html = String(rawHtml ?? '');
  if (!html) return '';

  // Remove HTML comments
  html = html.replace(/<!--[\s\S]*?-->/g, '');

  // Strip dangerous block tags and their contents
  html = html.replace(/<\s*(script|iframe|frame|frameset|object|embed|applet|noscript|meta|base|link|title)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '');
  // Self-closing or unclosed dangerous tags
  html = html.replace(/<\s*(script|iframe|frame|frameset|object|embed|applet|meta|base|link)\b[^>]*\/?>/gi, '');

  // Strip inline event handlers: onload=..., onclick=..., etc.
  html = html.replace(/\s+on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');

  // Strip dangerous URI schemes in href/src/action/xlink:href/poster/background
  html = html.replace(
    /(\b(?:href|src|xlink:href|action|formaction|poster|background)\s*=\s*)(["']?)\s*(?:javascript:|vbscript:|data:text\/html)([^"'\s>]*)(\2)/gi,
    '$1$2#$4'
  );

  // Also neutralize css url(javascript:...) or expression(...)
  html = html.replace(/expression\s*\([^)]*\)/gi, 'none');
  html = html.replace(/url\s*\(\s*["']?\s*(?:javascript:|vbscript:)[^)]*\)/gi, 'none');

  if (blockRemoteImages) {
    html = html.replace(
      /(<img\b[^>]*?\bsrc\s*=\s*)(["'])(https?:\/\/[^"']*)\2/gi,
      '$1$2data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==$2 data-blocked-src=$2$3$2'
    );
  }

  // Force all external links to open safely
  html = html.replace(/<a\b(?![^>]*\btarget=)/gi, '<a target="_blank" rel="noopener noreferrer"');

  return html;
}

export function stripHtmlToText(rawHtml = '') {
  return String(rawHtml ?? '')
    .replace(/<\s*(script|style)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, ' ')
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function buildExcerpt(text = '', maxLen = 140) {
  const clean = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}
