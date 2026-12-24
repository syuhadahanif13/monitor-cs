import type { CSSProperties } from 'react';
import type { ButirSurat } from '@rajaemas/shared';

/** Numbered points of a letter: bold heading, its text, then lettered sub-points (a., b.). */
export function ButirList({ butir, style, className }: { butir: ButirSurat[]; style?: CSSProperties; className?: string }) {
  return (
    <ol className={className} style={style}>
      {butir.map((b) => (
        <li key={b.judul} style={{ marginBottom: 6 }}>
          <b>{b.judul}</b>
          <div>{b.isi}</div>
          {b.sub && b.sub.length > 0 && (
            <ol type="a" style={{ paddingLeft: 20, margin: '2px 0 0' }}>
              {b.sub.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ol>
          )}
        </li>
      ))}
    </ol>
  );
}
