// Runs an LcdReader in its own thread. Searching a whole picture for the scale's digits takes seconds of
// pure computing; on the main thread that stops every camera picture and the RS232 weight meanwhile.
// LcdThread has the part of LcdReader the edge uses: frame(), setRoi(), roi, roiSource, dec, last, ms.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { LcdReader } from './lcdreader.js';

export class LcdThread {
  constructor({ decimals = null, log = console, onReading }) {
    Object.assign(this, { decimals, log, onReading });
    this.state = { roi: null, roiSource: null, dec: decimals, last: null, ms: 0 };
    this.manualRoi = null;
    this.worker = null;
    this.busy = false;
    this.retryAt = 0;
  }

  get roi() { return this.state.roi; }
  get roiSource() { return this.state.roiSource; }
  get dec() { return this.state.dec; }
  get last() { return this.state.last; }
  get ms() { return this.state.ms; }

  start() {
    const w = new Worker(new URL(import.meta.url), { workerData: { lcdReader: true, decimals: this.decimals } });
    this.worker = w;
    this.busy = false;
    w.unref();
    w.on('message', (m) => {
      if (m.log) this.log[m.log](m.text);
      if (m.reading) this.onReading?.(m.reading);
      if (m.state) this.state = m.state;
      if (m.done) this.busy = false;
    });
    w.on('error', (e) => this.log.warn(`[lcd] pembaca layar berhenti: ${e.message} — dijalankan ulang`));
    w.on('exit', () => {
      if (this.worker !== w) return;
      this.worker = null;
      this.retryAt = Date.now() + 3000;
    });
    if (this.manualRoi) w.postMessage({ roi: this.manualRoi });
  }

  /** Settings changed: the reading thread ends (a new LcdThread takes over). */
  stop() {
    const w = this.worker;
    this.worker = null;
    this.retryAt = Infinity;
    w?.terminate();
  }

  setRoi(roi) {
    this.manualRoi = roi ?? null;
    this.worker?.postMessage({ roi: this.manualRoi });
  }

  /** The newest picture; skipped while the previous one is still being read. */
  frame(buf) {
    if (!this.worker) {
      if (Date.now() < this.retryAt) return;
      this.start();
    }
    if (this.busy) return;
    this.busy = true;
    this.worker.postMessage({ buf });
  }
}

if (!isMainThread && workerData?.lcdReader) {
  const say = (log) => (text) => parentPort.postMessage({ log, text: String(text) });
  const reader = new LcdReader({
    decimals: workerData.decimals,
    log: { info: say('info'), warn: say('warn') },
    onReading: (reading) => parentPort.postMessage({ reading }),
  });
  const state = () => ({ roi: reader.roi, roiSource: reader.roiSource, dec: reader.dec, last: reader.last, ms: reader.ms });
  parentPort.on('message', (m) => {
    if ('roi' in m) reader.setRoi(m.roi);
    if (m.buf) reader.frame(Buffer.from(m.buf.buffer, m.buf.byteOffset, m.buf.byteLength));
    parentPort.postMessage({ state: state(), done: !!m.buf });
  });
}
