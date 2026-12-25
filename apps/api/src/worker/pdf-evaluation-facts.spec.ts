import { evaluationFacts } from './pdf-evaluation-facts';

describe('dense PDF evaluation', () => {
  const scope = { kind: 'ELEMENT', elementType: 'PARAGRAPH', property: 'fontSize' };
  const font = {
    scope,
    location: { nodeId: 'a', page: 1 },
    value: { type: 'NUMBER', value: '12' },
    unit: 'POINT',
  };
  const family = { ...font, scope: { ...scope, property: 'fontFamily' } };
  const page = { scope: { kind: 'PAGE', property: 'pageWidth' }, location: { page: 1 } };
  const citation = {
    scope: { kind: 'ELEMENT', elementType: 'CITATION', property: 'citationTargetResolved' },
    location: { nodeId: 'c1' },
  };
  const source = { facts: [page, font, family, citation], coverage: [] };
  const model = { kind: 'PDF', pdfStyleMembers: { a: ['b', 'c'] } };

  it('restores sites exactly once per requested property without mutating the artifact', () => {
    expect(evaluationFacts(source, model, [{ scope }, { scope }])).toEqual({
      ...source,
      facts: [
        page,
        font,
        ...['b', 'c'].map((nodeId) => ({ ...font, location: { page: 1, nodeId } })),
        citation,
      ],
    });
    expect(source.facts).toEqual([page, font, family, citation]);
  });
  it('keeps page and citation evidence when the snapshot requests no matching typography', () => {
    expect(
      evaluationFacts(source, model, [{ scope: { ...scope, elementType: 'HEADING' } }]),
    ).toEqual({ ...source, facts: [page, citation] });
  });
  it('leaves prior artifacts, ordinary PDFs and DOCX untouched', () => {
    for (const m of [undefined, { kind: 'PDF' }, { ...model, kind: 'DOCX' }]) {
      expect(evaluationFacts(source, m, [])).toBe(source);
    }
  });
  it('rejects the whole evaluation if requested sites exceed the shared bound', () => {
    expect(() =>
      evaluationFacts(
        source,
        { kind: 'PDF', pdfStyleMembers: { a: Array<string>(100000).fill('x') } },
        [{ scope }],
      ),
    ).toThrow(RangeError);
  });
});
