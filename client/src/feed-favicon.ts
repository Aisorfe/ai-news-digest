import { useEffect } from 'react';

export function useFeedFavicon(hasUnreadEvents: boolean) {
  useEffect(() => {
    const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!icon || !hasUnreadEvents) return;

    const originalHref = icon.href;
    const originalType = icon.type;
    const image = new Image();
    image.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 64;
      const context = canvas.getContext('2d');
      if (!context) return;

      context.drawImage(image, 1, 5, 58, 58);
      context.globalCompositeOperation = 'destination-out';
      context.beginPath();
      context.arc(50, 11, 13, 0, 2 * Math.PI);
      context.fill();

      context.globalCompositeOperation = 'source-over';
      context.fillStyle = '#f59e0b';
      context.beginPath();
      context.arc(50, 11, 9, 0, 2 * Math.PI);
      context.fill();

      icon.type = 'image/png';
      icon.href = canvas.toDataURL('image/png');
    };
    image.src = originalHref;

    return () => {
      image.onload = null;
      icon.type = originalType;
      icon.href = originalHref;
    };
  }, [hasUnreadEvents]);
}
