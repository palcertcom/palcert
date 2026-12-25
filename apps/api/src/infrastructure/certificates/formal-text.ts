import { createRequire } from 'node:module';

// bidi-js determines the visual order of runs. Fontkit must still receive
// logical Arabic within each run to join letters and position marks.
type Levels = { levels: Uint8Array };
const bidi = createRequire(__filename)('bidi-js')() as {
  getEmbeddingLevels(text: string): Levels;
  getReorderedIndices(text: string, levels: Levels): number[];
  getMirroredCharacter(character: string): string | null;
};

function runs(text: string): string[] {
  if (!/\p{Script=Arabic}/u.test(text)) return [text];
  const levels = bidi.getEmbeddingLevels(text);
  const indices = bidi.getReorderedIndices(text, levels);
  const parts: string[] = [];
  for (let i = 0; i < indices.length; ) {
    const start = indices[i]!;
    const rtl = (levels.levels[start]! & 1) === 1;
    let last = start;
    i++;
    while (
      i < indices.length &&
      indices[i] === last + (rtl ? -1 : 1) &&
      levels.levels[indices[i]!] === levels.levels[start]
    )
      last = indices[i++]!;
    const part = text.slice(Math.min(last, start), Math.max(last, start) + 1);
    // Fontkit reverses Arabic runs but does not mirror punctuation.
    const mirrored = rtl ? [...part].map((c) => bidi.getMirroredCharacter(c) ?? c) : [];
    if (rtl && !/\p{Script=Arabic}/u.test(part)) mirrored.reverse();
    parts.push(rtl ? mirrored.join('') : part);
  }
  return parts;
}

type Align = 'left' | 'right' | 'center';
const options = { lineBreak: false, features: [] };
const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });

// A box has a fixed budget. Wrap long names and even unspaced codes, then
// reduce the type size if necessary. Never crop a value or spill into the QR.
export function textBox(
  doc: PDFKit.PDFDocument,
  value: string,
  x: number,
  y: number,
  width: number,
  height: number,
  size: number,
  font: string,
  color: string,
  align: Align,
  single = false,
): void {
  const text = value.trim().replace(/\s+/gu, ' ');
  if (!text) return;
  doc.font(font).fillColor(color);
  // Glyph advances scale linearly. Cache repeated candidates across fit attempts.
  const widths = new Map<string, number>();
  let sizeNow = size;
  function measure(s: string) {
    const cached = widths.get(s);
    if (cached !== undefined) return cached * sizeNow;
    const advance = runs(s).reduce((w, part) => w + doc.widthOfString(part, options), 0);
    widths.set(s, advance / sizeNow);
    return advance;
  }
  for (let pt = size; pt >= 4; pt -= 0.25) {
    sizeNow = pt;
    doc.fontSize(pt);
    const leading = pt * 1.43;
    const lines: string[] = [];
    let line = '';
    if (single) line = text;
    else
      for (const word of text.split(' ')) {
        const candidate = line ? line + ' ' + word : word;
        if (measure(candidate) <= width) {
          line = candidate;
          continue;
        }
        if (line) lines.push(line);
        line = word;
        if (measure(word) > width) {
          line = '';
          for (const { segment } of segmenter.segment(word)) {
            if (line && measure(line + segment) > width) {
              lines.push(line);
              line = '';
            }
            line += segment;
          }
        }
      }
    lines.push(line);
    if ((lines.length - 1) * leading + pt * 1.15 > height || lines.some((s) => measure(s) > width))
      continue;
    const mid = y + height / 2 - ((lines.length - 1) * leading) / 2;
    lines.forEach((s, index) => {
      const gap = width - measure(s);
      let left = x + (align === 'right' ? gap : align === 'center' ? gap / 2 : 0);
      for (const part of runs(s)) {
        doc.text(part, left, mid + index * leading + 0.31 * pt, {
          ...options,
          baseline: 'alphabetic',
        });
        left += doc.widthOfString(part, options);
      }
    });
    return;
  }
  throw new Error('Certificate field exceeds A4 layout budget');
}
