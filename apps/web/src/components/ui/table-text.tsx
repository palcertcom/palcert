'use client';
import { useState } from 'react';

const segments =
  typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;

/** Keep combining marks, Arabic diacritics and emoji attached to their base. */
export function shorten(value: string, limit: number) {
  if (!segments || value.length <= limit) return value;
  let count = 0;
  for (const { index } of segments.segment(value)) {
    if (count++ === limit) return value.slice(0, index).trimEnd() + '…';
  }
  return value;
}

/** For text cells in specialised tables whose rows have their own actions. */
export function TableText({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const short = shorten(text, 32);
  if (short === text || !/\p{L}/u.test(text) || /[\p{Sc}]|^(?:USD|ILS|EUR|JOD)\s/iu.test(text))
    return <>{text}</>;
  return (
    <>
      <button
        className="pc-text-toggle"
        type="button"
        title={text}
        aria-label={text}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {open ? text : short}
      </button>
      <span className="pc-table-text">{text}</span>
    </>
  );
}
