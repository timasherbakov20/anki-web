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
  });
}

export function sanitizeCardHtml(rawHtml: string): string {
  ensureImgHook();
  return DOMPurify.sanitize(rawHtml, {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form'],
    FORBID_ATTR: ['style', 'onerror', 'onload', 'onclick', 'onmouseover', 'bgcolor', 'color'],
  });
}
