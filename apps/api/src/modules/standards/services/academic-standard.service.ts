import { Injectable } from '@nestjs/common';
import { academicPath, AppError, PalCertErrorCode, type AcademicMatch } from '@palcert/contracts';
import {
  TenantPrismaService,
  type TenantClient,
} from '../../../infrastructure/tenant/tenant-prisma.service';
import { ClockPort } from '../../auth/ports/clock.port';
import { SecurityEventService } from '../../auth/services/security-event.service';
import type { TenantContext } from '../../organizations/tenant-context';
import type { ResolveAcademicDto, DeriveAcademicDto } from '../dto/standards.dto';
import { toRuleDefinition, type StandardRuleRow } from './rule-mapping';
import { type RequestContext, validateForPublication } from './standard-version.service';
import { assertPlainText } from './text-safety';

function invalid(message: string): never {
  throw new AppError(PalCertErrorCode.VALIDATION_FAILED, { message });
}

/** Resolve from the authenticated tenant and the server clock, never a caller-supplied timestamp. */
async function current(
  tx: TenantClient,
  organizationId: string,
  input: ResolveAcademicDto,
  now: Date,
) {
  const path = academicPath(input.code);
  if (!path.length) invalid('Choose a valid academic scope.');
  const candidates = await tx.standardVersion.findMany({
    where: {
      organizationId,
      status: 'PUBLISHED',
      standard: {
        organizationId,
        code: { in: path },
        status: 'ACTIVE',
        documentTypeId: input.documentTypeId,
        documentType: { status: 'ACTIVE' },
      },
      AND: [
        { OR: [{ effectiveFrom: null }, { effectiveFrom: { lte: now } }] },
        { OR: [{ effectiveUntil: null }, { effectiveUntil: { gt: now } }] },
      ],
    },
    include: { standard: true },
  });
  for (const code of path) {
    const matches = candidates.filter((v) => v.standard.code === code);
    if (matches.length > 1)
      throw new AppError(PalCertErrorCode.CONFLICT, {
        message: 'More than one version matches the requested scope.',
      });
    if (matches[0]) return matches[0];
  }
  return null;
}

@Injectable()
export class AcademicStandardService {
  constructor(
    private readonly tenant: TenantPrismaService,
    private readonly clock: ClockPort,
    private readonly events: SecurityEventService,
  ) {}

  async resolve(
    context: TenantContext,
    input: ResolveAcademicDto,
  ): Promise<{ match: AcademicMatch | null }> {
    const { organizationId, userId } = context;
    return this.tenant.withTenant({ organizationId, userId }, async (tx) => {
      const version = await current(tx, organizationId, input, this.clock.now());
      if (!version?.contentHash) return { match: null };
      const rows = await tx.standardRule.findMany({
        where: { organizationId, standardVersionId: version.id },
        orderBy: [{ displayOrder: 'asc' }, { ruleCode: 'asc' }],
      });
      return {
        match: {
          standardId: version.standardId,
          versionId: version.id,
          code: version.standard.code,
          contentHash: version.contentHash,
          versionLabel: version.versionLabel,
          rules: rows.map(toRuleDefinition),
        },
      };
    });
  }

  /** Materialise all rules from one immutable parent. Never supersede its version. */
  async derive(
    context: TenantContext,
    input: DeriveAcademicDto,
    request: RequestContext,
  ): Promise<{ standardId: string; versionId: string }> {
    const { organizationId, userId } = context;
    for (const field of ['nameEn', 'nameAr', 'reference', 'versionLabel'] as const)
      assertPlainText(field, input[field]);
    return this.tenant
      .withTenant({ organizationId, userId }, async (tx) => {
        // A concurrent supersession must finish before we confirm the preview.
        const locked = await tx.$queryRaw<{ id: string }[]>`
       SELECT id FROM standard_versions WHERE id = ${input.sourceVersionId}::uuid
       AND organization_id = ${organizationId}::uuid AND status = 'PUBLISHED' FOR SHARE
     `;
        const source = await current(tx, organizationId, input, this.clock.now());
        if (
          !locked.length ||
          !source?.contentHash ||
          source.id !== input.sourceVersionId ||
          source.standard.code === input.code
        ) {
          throw new AppError(PalCertErrorCode.CONFLICT, {
            message: 'Preview the current parent before creating a narrower standard.',
          });
        }
        const rows = await tx.standardRule.findMany({
          where: { organizationId, standardVersionId: source.id },
        });
        const changed = rows.find((r) => r.ruleCode === input.ruleCode);
        if (!changed) invalid('Unknown parent rule.');
        const previous = toRuleDefinition(changed).expected;
        if (previous.type !== 'NUMBER' || input.value === previous.number)
          invalid('Choose a numeric rule and enter a different value.');
        const adjusted = rows.map((r) =>
          r.id === changed.id
            ? {
                ...r,
                expectedValue: { type: 'NUMBER', number: input.value },
                origin: 'ORGANIZATION_POLICY' as const,
                originReference: input.reference,
              }
            : r,
        );
        const validation = validateForPublication(adjusted as StandardRuleRow[], input.code);
        if (!validation.valid)
          throw new AppError(PalCertErrorCode.VALIDATION_FAILED, {
            message: 'Resolve rule conflicts before creating this draft.',
            details: { issues: validation.issues },
          });
        const standard = await tx.standard.create({
          data: {
            organizationId,
            documentTypeId: input.documentTypeId,
            code: input.code,
            nameEn: input.nameEn,
            nameAr: input.nameAr,
            createdByUserId: userId,
          },
        });
        const draft = await tx.standardVersion.create({
          data: {
            organizationId,
            standardId: standard.id,
            versionLabel: input.versionLabel,
            status: 'DRAFT',
            createdByUserId: userId,
            clonedFromVersionId: source.id,
            effectiveFrom: source.effectiveFrom,
            effectiveUntil: source.effectiveUntil,
            ruleSchemaVersion: source.ruleSchemaVersion,
          },
        });
        await tx.standardRule.createMany({
          data: adjusted.map((r) => ({
            organizationId,
            standardVersionId: draft.id,
            ruleCode: r.ruleCode,
            category: r.category,
            evaluationMode: r.evaluationMode,
            scope: r.scope as object,
            operator: r.operator,
            expectedValue: r.expectedValue as object,
            unit: r.unit,
            tolerance: r.tolerance,
            severity: r.severity,
            blocking: r.blocking,
            autofix: r.autofix,
            origin: r.origin,
            originReference: r.originReference,
            titleEn: r.titleEn,
            titleAr: r.titleAr,
            descriptionEn: r.descriptionEn,
            descriptionAr: r.descriptionAr,
            guidanceEn: r.guidanceEn,
            guidanceAr: r.guidanceAr,
            displayOrder: r.displayOrder,
            ruleSchemaVersion: r.ruleSchemaVersion,
          })),
        });
        const audit = {
          actorUserId: userId,
          requestId: request.requestId,
          ipAddress: request.ipAddress,
        };
        await this.events.auditWithin(tx, {
          ...audit,
          action: 'STANDARD_CREATED',
          targetType: 'Standard',
          targetId: standard.id,
          afterState: { code: input.code, documentTypeId: input.documentTypeId },
        });
        await this.events.auditWithin(tx, {
          ...audit,
          action: 'STANDARD_VERSION_CLONED',
          targetType: 'StandardVersion',
          targetId: draft.id,
          afterState: {
            clonedFromVersionId: source.id,
            parentHash: source.contentHash,
            standardId: standard.id,
            ruleCode: changed.ruleCode,
            previous: previous.number,
            value: input.value,
            ruleCount: rows.length,
          },
        });
        return { standardId: standard.id, versionId: draft.id };
      })
      .catch((error: unknown) => {
        if ((error as { code?: string })?.code === 'P2002')
          throw new AppError(PalCertErrorCode.STANDARD_CODE_TAKEN, {
            message: 'This scope already has a standard. Open its existing drafts.',
          });
        throw error;
      });
  }
}
