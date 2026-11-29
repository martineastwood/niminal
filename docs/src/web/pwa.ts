// PWA helpers for niminal studio: offline service worker registration and Screen Wake Lock while playing.

type WakeLockSentinelLike = { released?: boolean; release: () => Promise<void> };
type NavigatorWithWakeLock = Navigator & {
  wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> };
};

/** Register the Studio service worker so the engine and starter sets work offline. */
export function registerStudioSW(onReady?: () => void) {
  if (!('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .then((reg) => {
        if (reg.active) onReady?.();
      })
      .catch(() => {
        // Service workers are unavailable in some private/local contexts; Studio still works online.
      });
  });
}

/** Keeps the screen awake while a live session is playing so an iPad does not dim and suspend audio mid-set. */
export function createWakeLock() {
  let sentinel: WakeLockSentinelLike | null = null;
  let wanted = false;

  async function acquire() {
    if (!wanted || document.visibilityState !== 'visible') return;
    const api = (navigator as NavigatorWithWakeLock).wakeLock;
    if (!api || (sentinel && !sentinel.released)) return;
    try {
      sentinel = await api.request('screen');
    } catch {
      sentinel = null;
    }
  }

  async function release() {
    const current = sentinel;
    sentinel = null;
    if (current && !current.released) {
      try {
        await current.release();
      } catch {}
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && wanted) void acquire();
    else if (document.visibilityState !== 'visible') sentinel = null;
  });

  return {
    setActive(active: boolean) {
      wanted = active;
      if (active) void acquire();
      else void release();
    },
  };
}
