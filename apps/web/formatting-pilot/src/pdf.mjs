// Small binary writer shared by the synthetic QA document and image-based A4 reports.
const bytes = (s) => new globalThis.TextEncoder().encode(s);
const stream = (data, dict = '') => [
  bytes('<< ' + dict + ' /Length ' + data.length + ' >>\nstream\n'),
  data,
  bytes('\nendstream'),
];
function assemble(objects) {
  const parts = [],
    offsets = [];
  let length = 0;
  const append = (data) => {
    parts.push(data);
    length += data.byteLength;
  };
  append(bytes('%PDF-1.4\n%âãÏÓ\n'));
  objects.forEach((obj, i) => {
    offsets.push(length);
    append(bytes(i + 1 + ' 0 obj\n'));
    if (typeof obj === 'string') append(bytes(obj));
    else obj.forEach(append);
    append(bytes('\nendobj\n'));
  });
  const start = length;
  append(
    bytes(
      'xref\n0 ' +
        (objects.length + 1) +
        '\n0000000000 65535 f \n' +
        offsets.map((n) => String(n).padStart(10, '0') + ' 00000 n \n').join('') +
        'trailer\n<< /Root 1 0 R /Size ' +
        (objects.length + 1) +
        ' >>\nstartxref\n' +
        start +
        '\n%%EOF\n',
    ),
  );
  return new globalThis.Blob(parts, { type: 'application/pdf' });
}
const root = (count, stride) => [
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Count ' +
    count +
    ' /Kids [' +
    Array.from({ length: count }, (_, i) => i * stride + 3 + ' 0 R').join(' ') +
    '] >>',
];
const page = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] ';
export function imagePDF(images) {
  const objs = root(images.length, 3);
  for (const { data, width, height } of images) {
    const i = objs.length + 1;
    objs.push(
      page +
        '/Resources << /XObject << /R ' +
        (i + 2) +
        ' 0 R >> >> /Contents ' +
        (i + 1) +
        ' 0 R >>',
      stream(bytes('q 595.28 0 0 841.89 0 0 cm /R Do Q')),
      stream(
        data,
        '/Type /XObject /Subtype /Image /Width ' +
          width +
          ' /Height ' +
          height +
          ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode',
      ),
    );
  }
  return assemble(objs);
}
export function example() {
  const objs = root(5, 2);
  const label = (x, y, t, size = 12) =>
    'BT /F ' + size + ' Tf ' + x + ' ' + y + ' Td (' + t + ') Tj ET\n';
  const body = (x) =>
    Array.from({ length: 8 }, (_, i) =>
      label(x, 680 - 24 * i, 'A synthetic paragraph to demonstrate visible page boundaries.'),
    ).join('');
  const docs = [
    label(110, 600, 'PalCert sample thesis', 18),
    label(110, 710, 'Table of Contents', 16) +
      label(110, 675, 'Introduction ......................') +
      label(495, 675, '1') +
      label(110, 645, 'Chapter 2 ........................') +
      label(495, 645, '2') +
      label(303, 52, 'I'),
    '',
    label(110, 720, 'Introduction', 16) + body(110) + label(303, 52, '1'),
    label(124, 720, 'Chapter 2', 16) +
      body(124) +
      '0 g 117 400 404 12 re f\n' +
      label(316, 52, '2'),
  ];
  docs.forEach((s, i) => {
    const links =
      i === 1
        ? '/Annots [<< /Subtype /Link /Rect [108 672 505 688] /Dest [9 0 R /Fit] >> << /Subtype /Link /Rect [108 642 505 658] /Dest [11 0 R /Fit] >>]'
        : '';
    objs.push(
      page +
        '/Resources << /Font << /F << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> /Contents ' +
        (4 + 2 * i) +
        ' 0 R ' +
        links +
        ' >>',
      stream(bytes(s)),
    );
  });
  return new globalThis.File([assemble(objs)], 'PalCert-Sample.pdf', { type: 'application/pdf' });
}
