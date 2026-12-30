// Which serial port belongs to a Niton XRF analyzer. Kept apart from niton.js because the scale readers need it too:
// their "auto" port must never open (or send a poll command to) an X-ray instrument.
import fs from 'node:fs';
import path from 'node:path';

/** USB ids of Thermo Niton analyzers (vendor:product), from Thermo's own driver file. */
export const NITON_USB = new Set(['04d6:4002', '0ebb:0800', '0ebb:0801', '0ebb:0802']);

const baca = (f) => {
  try {
    return fs.readFileSync(f, 'utf8').trim().toLowerCase();
  } catch {
    return '';
  }
};

/** /dev paths of the connected Niton analyzers (Linux: /sys/class/tty/ttyACM0/device → USB interface → USB device). */
export function nitonPorts(sys = '/sys/class/tty') {
  let nama;
  try {
    nama = fs.readdirSync(sys).filter((d) => /^tty(ACM|USB)\d+$/.test(d));
  } catch {
    return [];
  }
  return nama
    .filter((d) => {
      let dir;
      try {
        dir = fs.realpathSync(path.join(sys, d, 'device'));
      } catch {
        return false;
      }
      for (let i = 0; i < 4; i++, dir = path.dirname(dir)) {
        const v = baca(path.join(dir, 'idVendor'));
        if (v) return NITON_USB.has(`${v}:${baca(path.join(dir, 'idProduct'))}`);
      }
      return false;
    })
    .sort()
    .map((d) => `/dev/${d}`);
}
