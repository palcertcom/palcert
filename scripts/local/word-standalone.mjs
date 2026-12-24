// Make an independent template from the reviewed Computer Engineering draft.
import { readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import {
  buildPortableStandardPackage,
  readPortableStandardPackage as read,
  serializePortableStandardPackage as serialize,
} from '../../packages/contracts/dist/standards/portable.js';

const [input, output] = process.argv.slice(2);
const result = read(readFileSync(input, 'utf8'));
assert(
  result.ok &&
    result.packageHash ===
      'sha256:6875940573694c416e441dda965b1c2faded9daa4c90a814ed844d1478a75400',
);
const { source, standard, schema, documentType, version, rules } = result.package;
const identity = {
  ...standard,
  code: 'IUG.PHD.EN.WORD.CE',
  nameEn: 'IUG Computer Engineering – English PhD Word formatting',
  nameAr: 'تدقيق تنسيق Word لرسائل الدكتوراه بالإنجليزية – هندسة الحاسوب – الجامعة الإسلامية بغزة',
};
const draft = buildPortableStandardPackage(
  {
    source: {
      ...source,
      standardCode: identity.code,
      standardNameEn: identity.nameEn,
      standardNameAr: identity.nameAr,
    },
    standard: identity,
    schema,
    documentType,
    version,
    rules,
  },
  new Date(result.package.exportedAt),
);
const data = serialize(draft);
const verified = read(data);
assert(verified.ok && verified.rules.length === 45 && verified.rules.every((r) => r.definition));
assert.deepEqual(verified.package.rules, rules);
writeFileSync(output, data, { flag: 'wx' });
console.log(verified.packageHash);
