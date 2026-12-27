import DOMPurify from 'dompurify';

const ALLOWED_TAGS = [
  'b',
  'i',
  'u',
  'em',
  'strong',
  'br',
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
];

const ALLOWED_ATTR = ['class', 'lang'];

export function sanitizeCardHtml(rawHtml: string): string {
  return DOMPurify.sanitize(rawHtml, {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form'],
    FORBID_ATTR: ['style', 'onerror', 'onload', 'onclick', 'onmouseover'],
  });
}
