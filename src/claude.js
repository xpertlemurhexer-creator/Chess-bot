// When the site runs as a claude.ai page, it can ask Claude directly (no download).
// Elsewhere (GitHub Pages, localhost) window.claude does not exist and these return null.
export async function connectClaude() {
  try {
    if (!window.claude || typeof window.claude.use !== 'function') return null;
    return await window.claude.use('sample');
  } catch { return null; }
}

let dlPromise = null;
export function claudeDownloads() {
  if (!dlPromise) {
    dlPromise = (async () => {
      try {
        if (!window.claude || typeof window.claude.use !== 'function') return null;
        return await window.claude.use('downloads');
      } catch { return null; }
    })();
  }
  return dlPromise;
}
