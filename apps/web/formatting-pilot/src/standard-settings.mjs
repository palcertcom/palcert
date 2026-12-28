// Pure compiler. Values originate in the selected immutable database version.
// Match literal aliases only. Tenant input is never executed or compiled as a regex.
const fold = (s) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s_-]/gu, '');
function aliases(input, prefix = false) {
  const names = input.split('|').map(fold).filter(Boolean);
  return {
    test(value) {
      const text = fold(value);
      return names.some((name) => (prefix ? text.startsWith(name) : text.includes(name)));
    },
  };
}
export function compileSettings(p) {
  return {
    ...p,
    margins: [p.marginLeft, p.marginRight, p.marginTop, p.marginBottom],
    abstractPages: [p.abstractFirst, p.abstractSecond],
    leading: [p.lineMin, p.lineMax],
    university: aliases(p.issuer),
    fonts: { AR: aliases(p.fontAR, true), EN: aliases(p.fontEN, true) },
  };
}
