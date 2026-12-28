import React, { useEffect, useRef } from 'react';
import { audioEngine } from '../audio/audioEngine';
import { sanitizeCardHtml } from '../utils/sanitize';

interface CardRichHtmlProps {
  html: string;
  className?: string;
  style?: React.CSSProperties;
}

/**
 * Безопасно отображает HTML карточки (через DOMPurify) и подгружает
 * контент-адресуемые картинки `<img data-media-sha256="...">` из IndexedDB / GitHub.
 */
export const CardRichHtml: React.FC<CardRichHtmlProps> = ({ html, className, style }) => {
  const ref = useRef<HTMLDivElement | null>(null);
  const safeHtml = sanitizeCardHtml(html);

  useEffect(() => {
    const container = ref.current;
    if (!container) return;

    const images = Array.from(container.querySelectorAll<HTMLImageElement>('img[data-media-sha256]'));
    if (images.length === 0) return;

    let cancelled = false;
    for (const img of images) {
      const sha = img.getAttribute('data-media-sha256');
      if (!sha) continue;
      if (img.getAttribute('src')) continue;

      void audioEngine.getMediaObjectUrl(sha).then((url) => {
        if (cancelled) return;
        if (url) {
          img.src = url;
          img.style.maxWidth = '100%';
          img.style.maxHeight = '240px';
          img.style.borderRadius = '10px';
          img.style.objectFit = 'contain';
        } else {
          img.alt = navigator.onLine ? 'Изображение не найдено' : 'Изображение недоступно офлайн';
        }
      });
    }

    return () => {
      cancelled = true;
    };
  }, [safeHtml]);

  return (
    <div
      ref={ref}
      className={className}
      style={style}
      dangerouslySetInnerHTML={{ __html: safeHtml }}
    />
  );
};
