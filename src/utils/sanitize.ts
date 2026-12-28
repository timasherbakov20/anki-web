import DOMPurify from 'dompurify';

const ALLOWED_TAGS = [
  'b',
  'i',
  'u',
  'em',
  'strong',
  'br',
  'hr',
  'p',
  'div',
  'span',
  'mark',
  'code',
  'pre',
  'ul',
  'ol',
  'li',
  'sub',
  'sup',
  'blockquote',
  'h1',
  'h2',
  'h3',
  'h4',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'ruby',
  'rt',
  'rp',
  'img',
];

const ALLOWED_ATTR = ['class', 'lang', 'src', 'alt', 'data-media-sha256', 'loading'];

let hookInstalled = false;
function ensureImgHook(): void {
  if (hookInstalled || typeof window === 'undefined') return;
  hookInstalled = true;
  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    // Защита от любых inline-обработчиков событий
    if (node.hasAttributes()) {
      for (const attr of Array.from(node.attributes)) {
        if (/^on/i.test(attr.name)) {
          node.removeAttribute(attr.name);
        }
      }
    }
    if (node.tagName === 'IMG') {
      const src = node.getAttribute('src');
      if (src && !/^(blob:|data:image\/)/i.test(src)) {
        node.removeAttribute('src');
      }
      const sha = node.getAttribute('data-media-sha256');
      if (sha && !/^[a-f0-9]{64}$/i.test(sha)) {
        node.removeAttribute('data-media-sha256');
      }
    }
    if (node.tagName === 'A') {
      const href = node.getAttribute('href');
      if (href && !/^https?:\/\//i.test(href.trim())) {
        node.removeAttribute('href');
      } else if (href) {
        node.setAttribute('rel', 'noopener noreferrer');
        node.setAttribute('target', '_blank');
      }
    }
  });
}

export function sanitizeCardHtml(rawHtml: string): string {
  ensureImgHook();
  return DOMPurify.sanitize(rawHtml, {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    ALLOW_DATA_ATTR: false,
    ALLOWED_URI_REGEXP: /^(?:https?:|blob:|data:image\/)/i,
    FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form'],
    FORBID_ATTR: ['style', 'onerror', 'onload', 'onclick', 'onmouseover', 'bgcolor', 'color'],
  });
}
