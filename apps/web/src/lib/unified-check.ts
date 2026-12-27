import { classifyReport } from './report-classification';
import { referenceProfile } from '@palcert/contracts/standards/reference-profile';
import { accountReport, pdfSource } from './check-layout';
import type { CheckResponse, CheckRuleResultResponse } from './api-client';
import type { Locale } from '@/i18n/locales';

export type Checklist = {
  passed: boolean;
  verdict: string;
  title: string;
  columns: string[];
  summary: string;
  scope: string;
  source?: string;
  external?: string[];
  items: {
    serial: number;
    id: string;
    state: 'pass' | 'fail' | 'review';
    title: string;
    note: string;
  }[];
};
type Progress = (page: number, count: number) => void;
type RenderRule = Pick<
  CheckRuleResultResponse,
  | 'ruleCode'
  | 'severity'
  | 'blocking'
  | 'evaluationMode'
  | 'outcome'
  | 'requiresReview'
  | 'displayOrder'
  | 'indeterminateFactCount'
  | 'totalViolationCount'
  | 'violationsTruncated'
>;
type Engine = {
  measure: (
    file: File,
    code: string,
    version: string,
    profile: ReturnType<typeof referenceProfile>,
    signal: AbortSignal,
    progress: Progress,
  ) => Promise<unknown>;
  checklist: (
    report: {
      rules: RenderRule[];
      findings: { code: string; pages: number[] }[];
      id: string;
      name: string;
      date: string;
      standard: string;
      footer: string;
      verdict: string;
      code: string;
      version: string;
      mathStage?: string;
    },
    scan: unknown,
    locale: Locale,
  ) => Checklist;
  tablePDF: (report: Checklist) => Promise<Blob>;
};
export async function engine(): Promise<Engine> {
  const path = '/check-layout/unified.mjs';
  return import(/* webpackIgnore: true */ path);
}

type Target = {
  documentId: string;
  documentVersionId: string;
  standardCode: string;
  standardVersionId: string;
  standardVersionLabel: string;
};
export async function preparePdf(
  target: Target,
  signal: AbortSignal,
  progress: Progress,
  local?: File,
) {
  const { documentId, documentVersionId, standardCode, standardVersionLabel } = target;
  const [module, { file }] = await Promise.all([
    engine(),
    pdfSource(documentId, documentVersionId, signal, local),
  ]);
  return module.measure(
    file,
    standardCode,
    standardVersionLabel,
    referenceProfile(standardCode),
    signal,
    progress,
  );
}

// Hand off aggregate observations only within this tab. Authorization and
// immutable account results are still fetched on every view.
const key = (id: string, t: Target) =>
  [
    id,
    t.documentId,
    t.documentVersionId,
    t.standardVersionId,
    t.standardCode,
    t.standardVersionLabel,
  ].join('/');
let recent: { key: string; scan: unknown } | undefined;
export function rememberPdf(id: string, target: Target, scan: unknown) {
  const entry = { key: key(id, target), scan };
  recent = entry;
  setTimeout(() => {
    if (recent === entry) recent = undefined;
  }, 300000);
}
export async function unifiedReport(
  check: CheckResponse,
  locale: Locale,
  signal: AbortSignal,
  progress: Progress,
  local?: File,
  mathStage: 'final' | 'pre-defence' = 'final',
) {
  const account = await accountReport(check);
  signal.throwIfAborted();
  const scan =
    recent?.key === key(check.id, check)
      ? recent.scan
      : await preparePdf(check, signal, progress, local);
  signal.throwIfAborted();
  const module = await engine();
  const report = classifyReport(
    module.checklist(
      { ...account, code: check.standardCode, version: check.standardVersionLabel, mathStage },
      scan,
      locale,
    ),
    locale,
  );
  return { report, make: () => module.tablePDF(report) };
}
