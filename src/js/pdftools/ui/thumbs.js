/** Lazy page thumbnails: pages render only when their holder scrolls near the viewport; canvases are cached. */
import { loadPdfDocument } from '../../pdf-reader.js';
import { getPdfWorker } from '../../vendor-loaders.js';

export async function createThumbnailer(bytes, maxSide = 220) {
  const reader = await loadPdfDocument(bytes, { worker: await getPdfWorker() });
  const cache = new Map();
  const queue = [];
  let busy = false;
  let alive = true;

  async function pump() {
    if (busy) return;
    busy = true;
    while (queue.length && alive) {
      const holder = queue.shift();
      const page = Number(holder.dataset.page);
      try {
        if (!cache.has(page)) cache.set(page, (await reader.renderPreview(page, maxSide)).canvas);
        if (holder.isConnected) holder.replaceChildren(cache.get(page));
      } catch {
        holder.classList.add('pt-thumb-failed');
      }
    }
    busy = false;
  }

  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        observer.unobserve(entry.target);
        queue.push(entry.target);
      }
      pump();
    },
    { rootMargin: '300px' },
  );

  return {
    observe(holder) {
      const page = Number(holder.dataset.page);
      if (cache.has(page)) holder.replaceChildren(cache.get(page));
      else observer.observe(holder);
    },
    async destroy() {
      alive = false;
      observer.disconnect();
      queue.length = 0;
      cache.clear();
      await reader.destroy();
    },
  };
}
