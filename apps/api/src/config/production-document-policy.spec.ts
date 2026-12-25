import { PalCertErrorCode } from '@palcert/contracts';
import { ApiConfigService } from './api-config.service';
import { AIReviewService } from '../modules/ai/services/ai-review.service';
import { SmartFixAIPlannerService } from '../modules/smartfix/services/smartfix-ai-planner.service';
import { DocumentVersionService } from '../modules/documents/services/document-version.service';

const config = new ApiConfigService({
  NODE_ENV: 'production',
  ALLOW_LEGACY_DOCUMENTS: true,
  AI_ENABLED: true,
  SMARTFIX_CLAUDE_DOCX_ENABLED: true,
  AI_PRIMARY_PROVIDER: 'anthropic',
} as never);

describe('production document policy', () => {
  it('takes priority over legacy upload and AI flags', () => {
    expect(config.pdfOnly).toBe(true);
    expect(config.fullDocxEnabled).toBe(false);
    for (const prototype of [AIReviewService.prototype, SmartFixAIPlannerService.prototype]) {
      const service = Object.assign(Object.create(prototype), { config });
      expect(() => service.assertEnabled()).toThrow(
        expect.objectContaining({ code: PalCertErrorCode.AI_DISABLED }),
      );
    }
  });
  it('blocks incompatible uploads before allocating a session', async () => {
    const service: DocumentVersionService = Object.assign(
      Object.create(DocumentVersionService.prototype),
      { config },
    );
    for (const [originalFilename, declaredMimeType, code] of [
      ['file.docx', 'application/pdf', PalCertErrorCode.FILE_EXTENSION_UNSUPPORTED],
      ['file.pdf', 'image/png', PalCertErrorCode.FILE_TYPE_MISMATCH],
    ] as const) {
      await expect(
        service.create(
          'user',
          'document',
          { originalFilename, declaredMimeType } as never,
          {} as never,
        ),
      ).rejects.toMatchObject({ code });
    }
  });
});
