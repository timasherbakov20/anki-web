import React, { useEffect, useRef } from 'react';
import { audioEngine } from '../audio/audioEngine';
import { sanitizeCardHtml } from '../utils/sanitize';

interface CardRichHtmlProps {
  html: string;
  className?: string;
  style?: React.CSSProperties;
}

function replaceImageWithPlaceholder(img: HTMLImageElement, label: string): void {
  const parent = img.parentNode;
  if (!parent) return;
  const existing = img.getAttribute('data-placeholder-rendered');
  if (existing === '1') return;
  img.setAttribute('data-placeholder-rendered', '1');
  const placeholder = document.createElement('span');
  placeholder.className = 'card-img-placeholder';
  placeholder.setAttribute('role', 'img');
  placeholder.setAttribute('aria-label', label);
  placeholder.textContent = label;
  parent.replaceChild(placeholder, img);
}

/**
 * Безопасно отображает HTML карточки (через DOMPurify) и подгружает
 * контент-адресуемые картинки `<img data-media-sha256="...">` из IndexedDB / GitHub.
 * Освобождает удержанные Blob URL при размонтировании / смене HTML.
 */
export const CardRichHtml: React.FC<CardRichHtmlProps> = ({ html, className, style }) => {
  const ref = useRef<HTMLDivElement | null>(null);
  const safeHtml = sanitizeCardHtml(html);

  useEffect(() => {
    const container = ref.current;
    if (!container) return;

    const images = Array.from(container.querySelectorAll<HTMLImageElement>('img'));
    if (images.length === 0) return;

    let cancelled = false;
    const retainedShas: string[] = [];

    for (const img of images) {
      const sha = img.getAttribute('data-media-sha256');
      if (!sha) {
        // Внешняя или обычная картинка — добавляем безопасный обработчик ошибки
        const onExternalError = () => {
          replaceImageWithPlaceholder(
            img,
            navigator.onLine ? 'Изображение недоступно' : 'Изображение недоступно офлайн',
          );
        };
        img.addEventListener('error', onExternalError, { once: true });
        continue;
      }

      const normalizedSha = sha.toLowerCase();
      img.addEventListener(
        'error',
        () => {
          replaceImageWithPlaceholder(img, 'Не удалось отобразить изображение');
        },
        { once: true },
      );

      void audioEngine.retainMediaUrl(normalizedSha).then((url) => {
        if (cancelled) {
          if (url) audioEngine.releaseMediaUrl(normalizedSha);
          return;
        }
        if (url) {
          retainedShas.push(normalizedSha);
          img.src = url;
          img.alt = img.alt || 'Изображение карточки';
        } else {
          replaceImageWithPlaceholder(
            img,
            navigator.onLine ? 'Изображение не найдено' : 'Изображение недоступно офлайн',
          );
        }
      });
    }

    return () => {
      cancelled = true;
      for (const sha of retainedShas) {
        audioEngine.releaseMediaUrl(sha);
      }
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

