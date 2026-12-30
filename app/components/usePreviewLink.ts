'use client';

import { useEffect, useState } from 'react';

/** The site's short preview link for a Share window. Asking for it also renews it. */
export function usePreviewLink(siteId: string | null | undefined, path = '/'): { url: string; failed: boolean } {
  const key = `${siteId} ${path}`;
  const [result, setResult] = useState<{ key: string; url: string; failed: boolean } | null>(null);
  useEffect(() => {
    if (!siteId) return;
    let cancelled = false;
    fetch('/api/sites/preview-link', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ siteId, path }),
    })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((d: { url: string }) => { if (!cancelled) setResult({ key, url: d.url, failed: false }); })
      .catch(() => { if (!cancelled) setResult({ key, url: '', failed: true }); });
    return () => { cancelled = true; };
  }, [siteId, path, key]);
  return result?.key === key ? result : { url: '', failed: false };
}
