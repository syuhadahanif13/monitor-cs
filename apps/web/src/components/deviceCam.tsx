import { useEffect, useRef, useState } from 'react';

/**
 * Device cameras (laptop webcam, tablet camera, USB camera) through the browser.
 * Browsers only allow this on HTTPS or localhost.
 */

export interface VideoDevice {
  deviceId: string;
  label: string;
}

export const cameraSupported = () => !!navigator.mediaDevices?.getUserMedia && window.isSecureContext;

const tidur = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** The camera is still held (just closed by a probe, or by another app): worth one more try after a moment. */
const sibuk = (e: unknown) => ['NotReadableError', 'AbortError', 'TrackStartError'].includes((e as Error)?.name);

/** A readable reason for the CS, with the browser's own error name for support. */
export function pesanKamera(e: unknown): string {
  const n = (e as Error)?.name ?? '';
  const m = (e as Error)?.message ?? String(e);
  if (n === 'NotAllowedError' || n === 'SecurityError') return 'Izin kamera ditolak. Izinkan kamera untuk aplikasi ini di Pengaturan tablet, lalu buka ulang.';
  if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'Kamera tidak ditemukan di perangkat ini.';
  if (sibuk(e)) return 'Kamera sedang dipakai aplikasi lain atau tidak bisa dinyalakan. Tutup aplikasi kamera lain, lalu coba lagi.';
  return `Kamera tidak bisa dibuka (${n || 'galat'}: ${m}).`;
}

/**
 * Opens a camera, from the best picture down to whatever works: some tablets (e.g. Huawei WebView) refuse
 * a 4K request or a remembered camera id, and others need a moment after a probe closed the camera.
 */
export async function bukaKamera(deviceId?: string): Promise<MediaStream> {
  const id = deviceId ? { deviceId: { exact: deviceId } } : {};
  const coba: MediaStreamConstraints[] = [
    { video: { ...id, width: { ideal: 3840 }, height: { ideal: 2160 } } },
    { video: { ...id, width: { ideal: 1920 }, height: { ideal: 1080 } } },
    ...(deviceId ? [{ video: { width: { ideal: 1920 }, height: { ideal: 1080 } } }] : []),
    { video: deviceId ? { deviceId } : true },
    { video: true },
  ];
  let galat: unknown = null;
  for (const c of coba) {
    for (let ulang = 0; ulang < 2; ulang++) {
      try {
        return await navigator.mediaDevices.getUserMedia(c);
      } catch (e) {
        galat = e;
        if ((e as Error)?.name === 'NotAllowedError' || (e as Error)?.name === 'SecurityError') throw e; // asking again will not help
        if (!sibuk(e)) break;
        await tidur(600);
      }
    }
  }
  throw galat;
}

/** Asks camera permission once, then lists the cameras (labels are empty before permission). */
export function useVideoDevices(enabled = true) {
  const [devices, setDevices] = useState<VideoDevice[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!enabled) return;
    if (!cameraSupported()) {
      setError('Kamera perangkat butuh HTTPS (atau localhost) dan browser yang mendukung.');
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const probe = await bukaKamera();
        probe.getTracks().forEach((t) => t.stop());
        await tidur(300); // some tablets need a moment before the camera can be opened again
        const list = (await navigator.mediaDevices.enumerateDevices())
          .filter((d) => d.kind === 'videoinput')
          .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Kamera ${i + 1}` }));
        // a WebView that lists no camera although one just opened: the default camera
        if (!cancelled) setDevices(list.length ? list : [{ deviceId: '', label: 'Kamera perangkat' }]);
      } catch (e) {
        if (!cancelled) setError(pesanKamera(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [enabled]);
  return { devices, error };
}

/** Live preview of one device camera; exposes the <video> element through `videoRef`. */
export function DeviceVideo({
  deviceId,
  videoRef,
  style,
}: {
  deviceId: string;
  videoRef?: React.MutableRefObject<HTMLVideoElement | null>;
  style?: React.CSSProperties;
}) {
  const ref = useRef<HTMLVideoElement | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    let stream: MediaStream | null = null;
    let cancelled = false;
    setErr('');
    // the camera's best picture (photos keep their original, foto mentah), else whatever this device can open
    bukaKamera(deviceId)
      .then((s) => {
        if (cancelled) return s.getTracks().forEach((t) => t.stop());
        stream = s;
        if (ref.current) {
          ref.current.srcObject = s;
          void ref.current.play().catch(() => {});
        }
      })
      .catch((e) => !cancelled && setErr(pesanKamera(e)));
    return () => {
      cancelled = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [deviceId]);
  return (
    <div className="panel" style={style}>
      {err ? (
        <div className="empty">{err}</div>
      ) : (
        <video
          ref={(el) => {
            ref.current = el;
            if (videoRef) videoRef.current = el;
          }}
          autoPlay
          playsInline
          muted
          style={{ width: '100%', height: '100%', objectFit: 'cover', position: 'absolute', inset: 0 }}
        />
      )}
    </div>
  );
}

/**
 * Grabs the current video frame as a JPEG data URL (null if the camera has no picture yet). A canvas too big for the
 * device (some tablets at 4K) gives an empty image: then a smaller one.
 */
export function captureJpeg(video: HTMLVideoElement | null, maxWidth = 1600, quality = 0.85): string | null {
  if (!video || !video.videoWidth) return null;
  for (const batas of [maxWidth, 2560, 1600]) {
    const scale = Math.min(1, batas / video.videoWidth);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) continue;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL('image/jpeg', quality);
    if (url.length > 1000) return url;
  }
  return null;
}

/** Like captureJpeg, but waits up to `ms` for the camera's first picture (just opened or switched). */
export async function captureJpegTunggu(video: () => HTMLVideoElement | null, maxWidth = 1600, quality = 0.85, ms = 3000): Promise<string | null> {
  for (let t = 0; t <= ms; t += 200) {
    const v = video();
    if (v?.videoWidth) return captureJpeg(v, maxWidth, quality);
    if (v?.paused) void v.play().catch(() => {});
    await new Promise((r) => setTimeout(r, 200));
  }
  return null;
}

/**
 * One frame of the camera, kept so several copies of the very same picture can be made: a small one to read
 * at once and the full-resolution original (foto mentah) afterwards.
 */
export function ambilBingkai(video: HTMLVideoElement | null): { salin: (maxSisi: number, quality: number) => string | null } | null {
  if (!video || !video.videoWidth) return null;
  const penuh = document.createElement('canvas');
  penuh.width = video.videoWidth;
  penuh.height = video.videoHeight;
  const ctx = penuh.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0);
  return {
    salin(maxSisi, quality) {
      // very large canvases fail to encode on some tablets: step down until a picture comes out
      for (const batas of [maxSisi, 2560, 1600]) {
        const scale = Math.min(1, batas / Math.max(penuh.width, penuh.height));
        let c = penuh;
        if (scale < 1) {
          c = document.createElement('canvas');
          c.width = Math.round(penuh.width * scale);
          c.height = Math.round(penuh.height * scale);
          c.getContext('2d')?.drawImage(penuh, 0, 0, c.width, c.height);
        }
        const url = c.toDataURL('image/jpeg', quality);
        if (url.length > 1000) return url;
      }
      return null;
    },
  };
}

/** A picture (data URL) made smaller when its longest side is over `maxSisi`; otherwise returned as it is. */
export async function kecilkanGambar(dataUrl: string, maxSisi = 2000, quality = 0.88): Promise<string> {
  try {
    const img = new Image();
    img.src = dataUrl;
    await img.decode();
    const sisi = Math.max(img.naturalWidth, img.naturalHeight);
    if (!sisi || sisi <= maxSisi) return dataUrl;
    const scale = maxSisi / sisi;
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * scale);
    c.height = Math.round(img.naturalHeight * scale);
    const ctx = c.getContext('2d');
    if (!ctx) return dataUrl;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0, c.width, c.height);
    const url = c.toDataURL('image/jpeg', quality);
    return url.length > 1000 && url.length < dataUrl.length ? url : dataUrl;
  } catch {
    return dataUrl;
  }
}

/**
 * A photo taken with the device camera (tablet / phone: the camera opens straight away; a laptop shows the file
 * picker), made smaller for upload. Null when cancelled. For proof photos such as the customer's Google review.
 */
export function fotoBukti(): Promise<string | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.setAttribute('capture', 'environment');
    input.onchange = () => {
      const f = input.files?.[0];
      if (!f) return resolve(null);
      const r = new FileReader();
      r.onload = () => void kecilkanGambar(String(r.result), 1600, 0.85).then(resolve, () => resolve(String(r.result)));
      r.onerror = () => resolve(null);
      r.readAsDataURL(f);
    };
    // no change event when the picker is closed without a photo: nothing to do then
    input.click();
  });
}
