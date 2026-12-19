import {
  isAuthoritativeSupport,
  propertySupportEntry,
  propertySupportsElementType,
} from '../analysis/property-support.js';
import { serializeCanonical } from './canonical.js';
import type { RuleDefinition } from './rule-schema.js';
import { isValidStandardCode, type StandardVersionValidationView } from './standard.js';

/**
 * The immutable standard code is already unique per tenant, hashed at publication
 * and portable. Only this opt-in namespace participates in academic resolution.
 * ACAD1.<family>.<language>.<degree>[.<faculty>[.<program>]]
 */
export function academicPath(code: string): string[] {
  if (
    !isValidStandardCode(code) ||
    !/^ACAD1\.[A-Z0-9]+\.(AR|EN)\.[A-Z0-9]+(?:\.[A-Z0-9]+){0,2}$/.test(code)
  )
    return [];
  const parts = code.split('.');
  return parts
    .slice(3)
    .map((_, i) => parts.slice(0, 4 + i).join('.'))
    .reverse();
}

export interface AcademicMatch {
  readonly standardId: string;
  readonly versionId: string;
  readonly code: string;
  readonly versionLabel: string;
  readonly contentHash: string;
  readonly rules: readonly RuleDefinition[];
}

type Issue = StandardVersionValidationView['issues'][number];
const LENGTH = new Set(['MILLIMETRE', 'CENTIMETRE', 'POINT', 'INCH']);
const COUNTS = new Set(['WORDS', 'PAGES', 'LINES', 'CHARACTERS', 'COUNT']);

// Two independent bounds are unambiguous. For any other repeated measurement
// require a single explicit decision, never last-write-wins or implicit conversion.
function complementary(a: RuleDefinition, b: RuleDefinition): boolean {
  const [low, high] = a.operator.startsWith('GREATER_THAN') ? [a, b] : [b, a];
  if (
    !low.operator.startsWith('GREATER_THAN') ||
    !high.operator.startsWith('LESS_THAN') ||
    low.unit !== high.unit ||
    low.expected.type !== 'NUMBER' ||
    high.expected.type !== 'NUMBER'
  )
    return false;
  const min = low.expected.number;
  const max = high.expected.number;
  const openMin = low.operator === 'GREATER_THAN';
  const openMax = high.operator === 'LESS_THAN';
  if (low.unit && COUNTS.has(low.unit)) {
    return (
      (openMin ? Math.floor(min) + 1 : Math.ceil(min)) <=
      (openMax ? Math.ceil(max) - 1 : Math.floor(max))
    );
  }
  return min < max || (min === max && !openMin && !openMax);
}

/** Called after individual rule validation, for draft preflight and locked publication. */
export function academicIssues(code: string, rules: readonly RuleDefinition[]): Issue[] {
  if (!code.startsWith('ACAD1.')) return [];
  if (!academicPath(code).length)
    return [
      {
        ruleCode: null,
        path: 'code',
        code: 'INVALID_SCOPE',
        message: 'Invalid academic standard code.',
      },
    ];
  const issues: Issue[] = [];
  const seen = new Map<string, RuleDefinition[]>();
  const language = code.split('.')[2];
  for (const rule of rules) {
    const report = (path: string, reason: string, message: string): void => {
      issues.push({ ruleCode: rule.ruleCode, path, code: reason, message });
    };
    if (rule.evaluationMode !== 'DETERMINISTIC' || rule.autofix !== 'NONE') {
      report(
        'evaluationMode',
        'DIRECT_ONLY',
        'Academic rules require direct evaluation and no automatic edits.',
      );
    }
    const s = rule.scope;
    const property = s.kind === 'METADATA' ? s.field : s.property;
    const entry = propertySupportEntry(property);
    if (
      !entry ||
      !entry.scopes.includes(s.kind) ||
      !isAuthoritativeSupport(entry.docx.support) ||
      (s.kind === 'ELEMENT' && !propertySupportsElementType(property, s.elementType))
    ) {
      report(
        'scope',
        'UNSUPPORTED_MEASUREMENT',
        'This DOCX property or scope has no direct measurement.',
      );
    } else {
      const kind = rule.expected.type;
      if (
        [
          'tableOfContentsPresent',
          'listOfFiguresPresent',
          'listOfTablesPresent',
          'captionChapterMatches',
        ].includes(property) &&
        kind !== 'BOOLEAN'
      ) {
        report('expected', 'INCOMPATIBLE_VALUE', 'Compare the measured flag with true or false.');
      }
      const value = entry.valueKind === 'ENUM' ? 'STRING' : entry.valueKind;
      if (
        kind !== 'NONE' &&
        kind !== value &&
        kind !== value + '_LIST' &&
        !(value === 'NUMBER' && kind === 'NUMBER_RANGE') &&
        !(value === 'STRING' && kind === 'PATTERN')
      ) {
        report(
          'expected',
          'INCOMPATIBLE_VALUE',
          'The value type does not match the measured property.',
        );
      }
      if (
        value === 'NUMBER' &&
        kind !== 'NONE' &&
        rule.unit !== (entry.unit ?? 'COUNT') &&
        !(entry.unit && LENGTH.has(entry.unit) && rule.unit && LENGTH.has(rule.unit))
      ) {
        report('unit', 'INCOMPATIBLE_UNIT', 'The unit does not match the measured property.');
      }
    }
    if (
      s.kind === 'SECTION' &&
      (property === 'abstractPresent' ||
        property === 'abstractWordCount' ||
        property === 'abstractPageCount') &&
      !s.sectionKey.startsWith('THESIS_' + language + '_ABSTRACT_')
    ) {
      report(
        'scope.sectionKey',
        'LANGUAGE_MISMATCH',
        'The abstract belongs to a different thesis language.',
      );
    }
    const key = serializeCanonical(s);
    const previous = seen.get(key) ?? [];
    if (previous.length && !(previous.length === 1 && complementary(previous[0]!, rule))) {
      report(
        'expected',
        'RULE_CONFLICT',
        'Resolve overlapping or incompatible rules for this measurement: ' +
          previous[0]!.ruleCode +
          ' and ' +
          rule.ruleCode +
          '.',
      );
    }
    previous.push(rule);
    seen.set(key, previous);
  }
  return issues;
}
