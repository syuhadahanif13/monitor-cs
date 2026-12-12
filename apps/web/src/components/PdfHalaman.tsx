// Shows a PDF as page images (pdf.js), so it also appears where the browser cannot show a PDF itself
// (the Android tablet's WebView). Used for letters stamped with e-meterai: the stamped PDF is the letter.
import { useEffect, useRef, useState } from 'react';

/** Slot under "Disaksikan petugas," in suratpdf.ts: 170 pt wide, 78 pt high, 20 pt below that line's top. */
const SAKSI = { label: 'Disaksikan petugas', lebar: 170, tinggi: 78, turun: 20 };

/**
 * `saksi`: the officer's signature (signed on the nota after the letter was stamped, so it is not in the PDF) is laid
 * over the officer's slot, beside the customer's signature. `ditempel` says whether the slot was found.
 */
export default function PdfHalaman({
  url,
  gagal,
  saksi,
  ditempel,
}: {
  url: string;
  gagal: () => void;
  saksi?: string | null;
  ditempel?: (ok: boolean) => void;
}) {
  const wadah = useRef<HTMLDivElement | null>(null);
  const [memuat, setMemuat] = useState(true);
  useEffect(() => {
    let batal = false;
    const el = wadah.current;
    if (!el) return;
    el.replaceChildren();
    (async () => {
      try {
        // legacy build: also runs on older Android WebViews
        const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
        const worker = (await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')).default;
        pdfjs.GlobalWorkerOptions.workerSrc = worker;
        const pdf = await pdfjs.getDocument({ url }).promise;
        const lebar = Math.min(el.clientWidth || 820, 820);
        const rasio = Math.min(window.devicePixelRatio || 1, 2);
        let ketemu = false;
        for (let n = 1; n <= pdf.numPages && !batal; n++) {
          const hal = await pdf.getPage(n);
          const v0 = hal.getViewport({ scale: 1 });
          const vp = hal.getViewport({ scale: (lebar / v0.width) * rasio });
          const c = document.createElement('canvas');
          c.width = Math.floor(vp.width);
          c.height = Math.floor(vp.height);
          c.className = 'pdf-halaman';
          c.setAttribute('aria-label', `Halaman ${n} dari ${pdf.numPages}`);
          await hal.render({ canvasContext: c.getContext('2d')!, viewport: vp }).promise;
          const bungkus = document.createElement('div');
          bungkus.className = 'pdf-hal';
          bungkus.appendChild(c);
          if (saksi && !ketemu) {
            const isi = await hal.getTextContent();
            const t: any = isi.items.find((i: any) => typeof i.str === 'string' && i.str.startsWith(SAKSI.label));
            if (t) {
              ketemu = true;
              // text-space origin is bottom-left; the line's top sits about one font size above its baseline
              const [x, y] = v0.convertToViewportPoint(t.transform[4], t.transform[5]);
              const ukuran = Math.hypot(t.transform[2], t.transform[3]) || 10;
              const tengah = x + (t.width || 0) / 2;
              const img = document.createElement('img');
              img.src = saksi;
              img.alt = 'Tanda tangan petugas';
              img.className = 'pdf-saksi';
              const pct = (v: number, of: number) => `${(v / of) * 100}%`;
              img.style.left = pct(tengah - SAKSI.lebar / 2, v0.width);
              img.style.top = pct(y - ukuran + SAKSI.turun, v0.height);
              img.style.width = pct(SAKSI.lebar, v0.width);
              img.style.height = pct(SAKSI.tinggi, v0.height);
              bungkus.appendChild(img);
            }
          }
          if (!batal) el.appendChild(bungkus);
        }
        if (!batal) {
          setMemuat(false);
          ditempel?.(ketemu);
        }
      } catch {
        if (!batal) gagal(); // fall back to the letter as signed
      }
    })();
    return () => {
      batal = true;
    };
  }, [url, saksi]);
  return (
    <div className="pdf-dokumen">
      {memuat && <div className="muted" style={{ textAlign: 'center', padding: 24 }}>Memuat surat bermeterai…</div>}
      <div ref={wadah} />
    </div>
  );
}
