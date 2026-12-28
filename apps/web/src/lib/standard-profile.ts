import {
  referenceCode,
  standardProfile,
  versionKey,
} from '../../formatting-pilot/src/standard-profile.mjs';
import type { CatalogueStandardResponse, CheckResponse } from './api-client';

export type StandardIdentity = Pick<
  CheckResponse,
  | 'organizationId'
  | 'standardId'
  | 'standardVersionId'
  | 'standardCode'
  | 'standardVersionLabel'
  | 'pdfPolicy'
>;

// Use the authoritative IDs even when the catalogue label and code repeat.
export function identityOf(target: StandardIdentity) {
  return {
    organizationId: target.organizationId,
    standardId: target.standardId,
    standardVersionId: target.standardVersionId,
    code: target.standardCode,
    pdfPolicy: target.pdfPolicy ?? null,
    version: target.standardVersionLabel,
  };
}
export function catalogueCode(item: CatalogueStandardResponse): string {
  if (item.pdfProfile) return item.pdfProfile;
  return referenceCode({
    organizationId: item.organizationId,
    standardId: item.id,
    standardVersionId: item.standardVersionId,
    code: item.code,
    version: item.versionLabel,
  });
}
export const checkCode = (check: StandardIdentity): string => referenceCode(identityOf(check));
export const checkProfile = (check: StandardIdentity) => standardProfile(identityOf(check));
export const checkBinding = (check: StandardIdentity) => versionKey(identityOf(check));
