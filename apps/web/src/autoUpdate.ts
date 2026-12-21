// New version on the server → reload the page by itself.
// The CS app and the customer tablet (Android WebView) stay open for days, so a deploy would otherwise
// only show after someone closes and reopens the app. The page compares its own bundle
// (/assets/index-<hash>.js) with the one the server's index page names now — every 5 minutes, when
// the app comes back to the screen, and when the network returns — and reloads when they differ.
// Never in the middle of work: only after a minute without taps or keys, and not while a text field
// has focus (a form being filled, a signature being drawn). All state lives on the server, so a
// reload just reconnects.

const CHECK_MS = 5 * 60_000;
const IDLE_MS = 60_000;

const bundleOf = (html: string) => /\/assets\/index-[\w-]+\.js/.exec(html)?.[0] ?? null;

export function startAutoUpdate() {
  const mine = [...document.querySelectorAll<HTMLScriptElement>('script[type="module"][src]')]
    .map((s) => new URL(s.src, location.href).pathname)
    .find((p) => /^\/assets\/index-[\w-]+\.js$/.test(p));
  if (!mine) return; // dev server (vite) — nothing to compare

  let lastInput = Date.now();
  let pending = false;
  for (const ev of ['pointerdown', 'keydown', 'touchstart']) window.addEventListener(ev, () => (lastInput = Date.now()), { passive: true, capture: true });

  const busy = () => {
    const a = document.activeElement as HTMLElement | null;
    const typing = !!a && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable);
    return typing || Date.now() - lastInput < IDLE_MS;
  };
  const tryReload = () => {
    if (pending && (document.visibilityState === 'hidden' || !busy())) location.reload();
  };
  const check = async () => {
    try {
      const res = await fetch('/', { cache: 'no-store', headers: { accept: 'text/html' } });
      if (!res.ok) return;
      const theirs = bundleOf(await res.text());
      if (theirs && theirs !== mine) pending = true;
    } catch {
      return; // offline: try again later
    }
    tryReload();
  };

  setInterval(check, CHECK_MS);
  setInterval(tryReload, 15_000); // a found update waits for a quiet moment
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && void check());
  window.addEventListener('online', () => void check());
  setTimeout(check, 20_000);
}

// A page file that fails to load (a deploy in progress: the new page asked an old server for a new chunk) leaves the
// app blank. Fetch the files that failed again past the browser cache (a 404 may be cached there), then reload.
// At most 3 times in 2 minutes, waiting longer each time, so a real outage does not reload forever.
const KUNCI_ULANG = 'muat-ulang-aset';

export function startChunkRecovery() {
  let terjadwal = false; // several files of one page can fail together: one attempt per page load
  window.addEventListener('vite:preloadError', (ev) => {
    if (terjadwal) return;
    terjadwal = true;
    const now = Date.now();
    let catatan: { n: number; sejak: number } = { n: 0, sejak: now };
    try {
      const c = JSON.parse(sessionStorage.getItem(KUNCI_ULANG) ?? 'null');
      if (c && now - c.sejak < 2 * 60_000) catatan = c;
    } catch {
      /* no session storage: still try once */
    }
    if (catatan.n >= 3) return;
    catatan.n++;
    try {
      sessionStorage.setItem(KUNCI_ULANG, JSON.stringify(catatan));
    } catch {
      /* ignore */
    }
    const disebut = /https?:\/\/\S+\.(?:js|css)/.exec(String((ev as Event & { payload?: unknown }).payload ?? ''))?.[0];
    const gagal = (performance.getEntriesByType('resource') as (PerformanceResourceTiming & { responseStatus?: number })[])
      .filter((e) => new URL(e.name).pathname.startsWith('/assets/') && (e.responseStatus ?? 0) >= 400)
      .map((e) => e.name);
    const ulang = [...new Set([...(disebut ? [disebut] : []), ...gagal])];
    setTimeout(() => {
      void Promise.allSettled(ulang.map((u) => fetch(u, { cache: 'reload' }))).then(() => location.reload());
    }, [2_000, 5_000, 10_000][catatan.n - 1]);
  });
}
