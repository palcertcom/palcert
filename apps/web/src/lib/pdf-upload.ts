export const pdfAccept = '.pdf,application/pdf';
export function isPdfUpload(file: File) {
  return (
    /\.pdf$/i.test(file.name) &&
    ['', 'application/pdf', 'application/octet-stream'].includes(file.type.toLowerCase())
  );
}
