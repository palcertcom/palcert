// Local supervised k-nearest-neighbour regression. Generate labelled displacements
// from synthetic correctly aligned layouts. No user files, text or network.
const step = 25.4 / (72 * 2.5);
const priors = [0, 0.5, 1.5, 3, 6, 10, 18, 28, 45, 75];
const train = [];
for (const left of priors)
  for (const right of priors) {
    for (let shift = -10; shift <= 10; shift += 0.5) {
      train.push({ a: left + shift, b: right - shift, drift: shift, undo: -shift });
    }
  }
export function predict(a, b, offset) {
  const nearest = [];
  for (const t of train) {
    const distance =
      (a - t.a) ** 2 + (b - t.b) ** 2 + (offset === null ? 0 : 16 * (offset - t.drift) ** 2);
    if (nearest.length === 9 && nearest[8].distance <= distance) continue;
    const entry = { distance, undo: t.undo };
    let i = nearest.length;
    while (i > 0 && nearest[i - 1].distance > distance) i--;
    nearest.splice(i, 0, entry);
    if (nearest.length > 9) nearest.pop();
  }
  let sum = 0,
    weights = 0;
  for (const { distance, undo } of nearest) {
    const w = 1 / (distance + 0.01);
    sum += w * undo;
    weights += w;
  }
  return sum / weights;
}
// The model suggests a displacement. Only a translation inside the valid
// interval is allowed. Snap to a whole pixel on the analyzer's rendering grid.
function axis(a, b, offset, limit) {
  const lo = Math.ceil(Math.max(-a, -limit, offset === null ? -limit : -offset - 1) / step);
  const hi = Math.floor(Math.min(b, limit, offset === null ? limit : 1 - offset) / step);
  if (lo > hi) return null;
  const guess = Math.round(predict(a, b, offset) / step);
  // Prefer integral PDF points when feasible to minimize rounding by viewers.
  const whole = 5 * Math.round(guess / 5);
  return whole >= lo && whole <= hi ? whole : Math.max(lo, Math.min(hi, guess));
}
export function propose(pages, result) {
  const plan = [];
  const left = result.lang === 'ar' ? 30 : 35;
  const right = 65 - left;
  const targets = new Map();
  for (const issue of result.findings) {
    if (!/^(inset[0-3]|prelimMargins|footer)$/.test(issue.code)) continue;
    for (const n of issue.pages) {
      if (!targets.has(n)) targets.set(n, []);
      targets.get(n).push(issue.code);
    }
  }
  for (const p of pages) {
    const codes = targets.get(p.page);
    if (
      !codes ||
      !p.a4 ||
      p.thin ||
      p.separator ||
      !p.margins ||
      !p.proof ||
      p.proof.annotated ||
      p.proof.scale !== 2.5 ||
      p.page === 1 ||
      p.page === 3
    )
      continue;
    if (p.letter && p.offset === null) continue;
    const [l, r, t, b] = p.margins;
    const horizontal = codes.some((c) => !['inset2', 'inset3'].includes(c));
    const vertical = codes.some((c) => ['inset2', 'inset3'].includes(c));
    const x = horizontal ? axis(l - left, r - right, p.offset, 10) : 0;
    const y = vertical ? axis(t - 30, b - 30, null, 7) : 0;
    if (x === null || y === null || (!x && !y)) continue;
    if (y && p.proof.footer !== null) {
      const gap = p.proof.footer - y * step;
      if (gap < 10 || gap > 28) continue;
    }
    const [x0, y0, x1, y1] = p.proof.box;
    if (x0 + x < 8 || y0 + y < 8 || x1 + x > p.proof.w - 8 || y1 + y > p.proof.h - 8) continue;
    plan.push({ page: p.page, x, y, codes });
  }
  return plan;
}
export const millimetres = (pixels) => (Math.abs(pixels) * step).toFixed(2);
export const occurrences = (rows) => rows.reduce((sum, row) => sum + row.pages.length, 0);
function subset(next, prior) {
  const known = new Set(prior.flatMap((row) => row.pages.map((n) => row.code + '@' + n)));
  return next.every((row) => row.pages.every((n) => known.has(row.code + '@' + n)));
}
export function verified(before, after, plan) {
  const a = before.r,
    b = after.r;
  if (
    !plan.length ||
    a.lang !== b.lang ||
    a.total !== b.total ||
    before.pages.length !== after.pages.length ||
    a.stats.links !== b.stats.links ||
    a.stats.matched !== b.stats.matched ||
    a.stats.unverified !== b.stats.unverified ||
    a.stats.bodyPages !== b.stats.bodyPages ||
    a.stats.captions !== b.stats.captions ||
    a.stats.offSize !== b.stats.offSize ||
    JSON.stringify(a.stats.corrections) !== JSON.stringify(b.stats.corrections) ||
    !subset(b.findings, a.findings) ||
    !subset(b.review, a.review) ||
    occurrences(b.findings) >= occurrences(a.findings)
  )
    return false;
  const byPage = new Map(plan.map((t) => [t.page, t]));
  return before.pages.every((p, i) => {
    const q = after.pages[i],
      move = byPage.get(p.page);
    if (
      !q ||
      q.page !== p.page ||
      q.letter !== p.letter ||
      q.index !== p.index ||
      q.thin !== p.thin ||
      q.separator !== p.separator ||
      !p.proof?.text ||
      !p.proof?.pixels ||
      p.proof.text !== q.proof?.text ||
      p.proof.pixels !== q.proof?.pixels ||
      p.proof.w !== q.proof.w ||
      p.proof.h !== q.proof.h
    )
      return false;
    if (!move) return p.proof.box.every((n, j) => q.proof.box[j] === n);
    return (
      p.proof.box.every((n, j) => q.proof.box[j] === n + (j % 2 ? move.y : move.x)) &&
      !b.findings.some((row) => move.codes.includes(row.code) && row.pages.includes(p.page))
    );
  });
}
