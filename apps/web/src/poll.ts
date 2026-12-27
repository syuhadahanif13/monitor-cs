/**
 * Polling that only runs while the tab is visible. A tab in the background (another tab in front, the window
 * minimised, the screen locked) asks the server nothing; when it comes back, it loads at once if a round was missed
 * and carries on at the same pace. Returns the cleanup for useEffect.
 *
 *   useEffect(() => pollSaatTerlihat(load, 60_000), [deps]);
 *
 * fn is not called at the start: the caller loads first itself, as before.
 */
export function pollSaatTerlihat(fn: () => unknown, ms: number): () => void {
  let timer: number | undefined;
  let terakhir = Date.now();
  const jalan = () => {
    terakhir = Date.now();
    void fn();
  };
  const mulai = () => {
    if (timer === undefined) timer = window.setInterval(jalan, ms);
  };
  const henti = () => {
    if (timer !== undefined) window.clearInterval(timer);
    timer = undefined;
  };
  const ubah = () => {
    if (document.hidden) return henti();
    if (Date.now() - terakhir >= ms) jalan();
    mulai();
  };
  document.addEventListener('visibilitychange', ubah);
  if (!document.hidden) mulai();
  return () => {
    henti();
    document.removeEventListener('visibilitychange', ubah);
  };
}
