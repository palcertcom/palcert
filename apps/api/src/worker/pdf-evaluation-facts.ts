export interface EvaluationScope {
  readonly kind: string;
  readonly elementType?: string;
  readonly property?: string;
}

interface Fact {
  readonly scope: EvaluationScope;
  readonly location?: { readonly nodeId?: string };
}

export interface PdfStyleIndex {
  readonly kind?: string;
  readonly pdfStyleMembers?: Readonly<Record<string, readonly string[]>>;
}

const MAX_FACTS = 100_000;

/**
 * Called after digest and artifact validation. A dense PDF may store one
 * typography observation per identical style on a page. Restore every site
 * of the properties requested by the snapshot, so exact counts and violation
 * locations still reach the Python engine. Leave finer selection to FactIndex.
 */
export function evaluationFacts(
  factSet: unknown,
  model: PdfStyleIndex | undefined,
  rules: readonly { readonly scope: EvaluationScope }[],
): unknown {
  const members = model?.kind === 'PDF' ? model.pdfStyleMembers : undefined;
  if (!members) return factSet;

  const key = (scope: EvaluationScope) => JSON.stringify([scope.elementType, scope.property]);
  const requested = new Set(
    rules.filter(({ scope }) => scope.kind === 'ELEMENT').map(({ scope }) => key(scope)),
  );
  const source = factSet as { readonly facts: readonly Fact[] };
  const facts: Fact[] = [];
  for (const fact of source.facts) {
    const node = fact.location?.nodeId;
    const sites =
      fact.scope.kind === 'ELEMENT' && node && Object.hasOwn(members, node)
        ? members[node]
        : undefined;
    if (sites && !requested.has(key(fact.scope))) continue;
    if (facts.length + 1 + (sites?.length ?? 0) > MAX_FACTS) {
      throw new RangeError('Requested PDF evidence exceeds the evaluation fact limit');
    }
    facts.push(fact);
    if (sites) {
      for (const nodeId of sites) {
        facts.push({ ...fact, location: { ...fact.location, nodeId } });
      }
    }
  }
  return { ...source, facts };
}
