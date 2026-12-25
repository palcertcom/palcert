import { Injectable } from '@nestjs/common';
import { computeCertificateClaimHash } from '@palcert/contracts';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import PDFDocument from 'pdfkit';
import { CertificateRendererPort, type RenderedCertificate } from './certificate-renderer.port';
import { SEAL } from './certificate-seal';
import { textBox } from './formal-text';
import { encodeVerificationQr } from './verification-qr';

const local = createRequire(__filename);
const font = (path: string) => readFileSync(local.resolve(path));
const fonts = {
  cairo: font('@expo-google-fonts/cairo/400Regular/Cairo_400Regular.ttf'),
  bold: font('@expo-google-fonts/cairo/700Bold/Cairo_700Bold.ttf'),
  heavy: font('@expo-google-fonts/cairo/800ExtraBold/Cairo_800ExtraBold.ttf'),
  latin: font('@fontsource/noto-sans/files/noto-sans-latin-400-normal.woff'),
  strong: font('@fontsource/noto-sans/files/noto-sans-latin-700-normal.woff'),
};
const navy = '#0b293f',
  ink = '#162c3d',
  gold = '#90631e',
  muted = '#465b68',
  rule = '#ccd4d8';
const epoch = new Date(0);
type Input = Parameters<CertificateRendererPort['render']>[0];

@Injectable()
export class PdfKitCertificateRenderer extends CertificateRendererPort {
  get rendererName(): string {
    return 'palcert-pdfkit';
  }
  get rendererVersion(): string {
    return 'pdfkit@0.20.2+qrcode@1.5.4+noto@5.3.0+cairo@0.4.2+bidi@1.0.3';
  }
  get templateVersion(): string {
    return '2.0.0';
  }

  async render(params: Input): Promise<RenderedCertificate> {
    const { claim, labels, verificationUrl, locale = 'en', revoked = false } = params;
    const ar = locale === 'ar';
    const title = ar ? labels.titleAr : labels.title;
    const fields = ar ? labels.fieldsAr : labels.fields;
    const qr = await encodeVerificationQr(verificationUrl);
    const doc = new PDFDocument({
      size: 'A4',
      margin: 0,
      lang: locale,
      info: {
        Title: title + ' ' + claim.certificateNumber,
        Author: 'PalCert',
        Subject: title,
        Keywords: claim.certificateNumber,
        Producer: 'PalCert',
        Creator: 'PalCert',
        CreationDate: epoch,
        ModDate: epoch,
      },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    const done = new Promise<void>((resolve, reject) => {
      doc.on('end', resolve);
      doc.on('error', reject);
    });
    for (const [name, bytes] of Object.entries(fonts)) doc.registerFont(name, bytes);
    // The first page already exists. Treat automatic pagination as a rendering failure.
    doc.on('pageAdded', () => {
      throw new Error('Unexpected certificate page');
    });
    const margin = 41,
      width = doc.page.width - 2 * margin;
    const start = ar ? 'right' : 'left',
      end = ar ? 'left' : 'right';
    const pos = (offset: number, w: number) => margin + (ar ? width - offset - w : offset);
    const regular = ar ? 'cairo' : 'latin',
      strong = ar ? 'heavy' : 'strong';
    const box = (
      text: string,
      offset: number,
      y: number,
      w: number,
      h: number,
      pt: number,
      face = regular,
      color = ink,
      align: 'left' | 'right' | 'center' = start,
      single = false,
    ) => textBox(doc, text, pos(offset, w), y, w, h, pt, face, color, align, single);
    const line = (y: number, color = rule, weight = 0.55) =>
      doc.rect(margin, y, width, weight).fill(color);

    doc.image(SEAL, pos(-4, 63), 31, { width: 63, height: 63 });
    box('PalCert', 66, 34, 134, 36, 25, 'heavy', navy);
    box(
      ar ? 'التحقق والاعتماد' : 'Verification & Certification',
      66,
      70,
      158,
      19,
      ar ? 11 : 9,
      'bold',
      gold,
    );
    box(
      ar ? 'رقم الشهادة' : 'Certificate number',
      232,
      43,
      width - 232,
      17,
      10.5,
      regular,
      muted,
      end,
    );
    box(claim.certificateNumber, 221, 60, width - 221, 20, 11, 'Courier-Bold', ink, end, true);
    line(104, navy, 1.5);
    doc.rect(pos(0, 101), 104, 101, 1.5).fill('#b18131');
    box(title, 0, 115, width, 46, ar ? 28 : 25, ar ? 'heavy' : 'Times-Bold', navy, 'center', true);
    box(
      ar ? labels.statementAr : labels.statement,
      10,
      164,
      width - 20,
      60,
      ar ? 13 : 11.3,
      regular,
      ink,
      'center',
    );

    doc.rect(margin, 232, width, 60).fill('#f2f5f6');
    doc.rect(doc.page.width / 2, 245, 0.5, 34).fill('#bbc8ce');
    const result = (label: string, value: string, offset: number) => {
      box(label, offset + 6, 234, 136, 55, ar ? 12 : 10.2, regular, muted, end, true);
      box(value, offset + 154, 234, 97, 55, ar ? 18 : 14, strong, navy, start, true);
    };
    result(fields.technicalResult, ar ? 'مطابق' : 'Compliant', 0);
    result(fields.institutionDecision, ar ? 'مقبول' : 'Approved', width / 2);
    const section = (label: string, y: number) => {
      box(label, 0, y, width, 25, ar ? 14 : 11, strong, gold);
      line(y + 26, '#b18131');
    };
    section(ar ? 'بيانات التقديم الرسمي' : 'OFFICIAL SUBMISSION DETAILS', 308);
    const row = (
      label: string,
      value: string,
      y: number,
      h: number,
      bold = false,
      other?: [string, string],
    ) => {
      box(label, 0, y, 111, h, ar ? 11.3 : 10, regular, muted);
      // A captured name may be Arabic, English or mixed regardless of the reader's locale.
      box(
        value,
        123,
        y + 2,
        other ? 167 : width - 123,
        h - 4,
        ar ? 12 : 11,
        bold ? 'bold' : 'cairo',
        bold ? navy : ink,
      );
      if (other) {
        box(other[0], 300, y, 92, h, ar ? 11.3 : 10, regular, muted);
        box(other[1], 400, y, width - 400, h, 11, 'cairo');
      }
      line(y + h);
    };
    row(fields.organization, claim.organizationName, 334, 33, true);
    row(fields.documentType, claim.documentTypeName, 367, 33, false, [
      fields.documentFormat,
      claim.documentFormat,
    ]);
    row(fields.standard, claim.standardName, 400, 37);
    row(fields.standardVersion, claim.standardCode + ' · ' + claim.standardVersionLabel, 437, 28);
    row(fields.issued, claim.issuedAt.slice(0, 10), 465, 26, false, [
      fields.validity,
      claim.validUntil?.slice(0, 10) ?? '—',
    ]);

    section(ar ? 'البصمات الرقمية' : 'DIGITAL FINGERPRINTS', 498);
    const hashes = [
      [fields.documentHash, claim.documentSha256],
      [fields.reportHash, claim.reportHash],
      [fields.standardHash, claim.standardContentHash],
      [fields.evidenceHash, claim.submissionEvidenceHash],
      [fields.claimHash, computeCertificateClaimHash(claim)],
    ] as const;
    hashes.forEach(([label, hash], i) => {
      const y = 527 + i * 22;
      box(label, 0, y, 129, 22, ar ? 10 : 9, regular, muted, start, true);
      box(hash, 133, y, width - 133, 22, 8.85, 'Courier', ink, end, true);
      if (i < 4) line(y + 22);
    });

    line(652, navy);
    doc.image(qr, pos(0, 79), 659, { width: 79, height: 79 });
    box(fields.verify, 97, 675, width - 97, 24, 14, strong, navy);
    box(verificationUrl, 97, 699, width - 97, 26, 9.6, 'latin', '#10486a', start);
    if (revoked)
      box(ar ? 'شهادة ملغاة' : 'REVOKED', 97, 674, width - 97, 25, 13, strong, '#a21c25', end);
    doc.link(pos(97, width - 97), 699, width - 97, 26, verificationUrl);
    box(
      ar ? labels.disclaimerAr : labels.disclaimer,
      0,
      742,
      width,
      52,
      ar ? 10 : 9,
      regular,
      muted,
    );
    line(797);
    box(
      revoked
        ? ar
          ? 'شهادة ملغاة'
          : 'REVOKED'
        : ar
          ? 'بالسيرت · التحقق والاعتماد'
          : 'PalCert · Verification & Certification',
      0,
      800,
      355,
      22,
      10,
      revoked ? strong : regular,
      revoked ? '#a21c25' : gold,
    );
    box(ar ? 'صفحة 1 من 1' : 'Page 1 of 1', width - 120, 800, 120, 22, 10, regular, muted, end);
    doc.end();
    await done;
    const bytes = Buffer.concat(chunks);
    return {
      bytes,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      rendererName: this.rendererName,
      rendererVersion: this.rendererVersion + '+' + locale + (revoked ? '+revoked' : ''),
      templateVersion: this.templateVersion,
    };
  }
}
