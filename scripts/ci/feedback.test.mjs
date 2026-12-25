import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { classify, feedback } from './feedback.mjs';

const push = { GITHUB_WORKFLOW: 'CI', GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/copy' };
const draft = {
  GITHUB_WORKFLOW: 'CI',
  GITHUB_EVENT_NAME: 'pull_request',
  PR_DRAFT: 'true',
  GITHUB_BASE_REF: 'main',
};
const edit = (file) => ':100644 100644 120abcd aabbccd M\0' + file + '\0';
const readme = edit('README.md');

test('documentation only', () => {
  assert.equal(classify(readme + edit('docs/operations/ci.md')), 'docs');
});

test('catalogues, styles, and combinations with documentation exercise the web build', () => {
  for (const file of [
    'i18n/messages.ts',
    'i18n/checks-messages.ts',
    'styles/landing.css',
    'components/unified-pdf-report.module.css',
  ]) {
    assert.equal(classify(readme + edit('apps/web/src/' + file)), 'web', file);
  }
});

test('any other file requires all gates, even after hundreds of eligible files', () => {
  for (const path of [
    'apps/api/src/finance.ts',
    'apps/web/src/app/page.tsx',
    'apps/web/src/i18n/messages.spec.ts',
    'apps/web/public/check-layout/unified.mjs',
    'services/document-engine/app/main.py',
    'packages/database/schema.prisma',
    'pnpm-lock.yaml',
    '.github/workflows/ci.yml',
    'docker/api.Dockerfile',
    'docs/a.md\napps/api.ts',
  ]) {
    assert.equal(classify(readme.repeat(350) + edit(path)), 'full', path);
  }
});

test('empty, partial, removed, moved, symlink and executable changes fall back to full', () => {
  for (const input of [
    '',
    readme.slice(0, -1),
    readme.replace(' M', ' D'),
    readme.replace(' M', ' R100'),
    readme.replace('100644 100644', '100644 120000'),
    readme.replace('100644 100644', '100644 100755'),
  ]) {
    assert.equal(classify(input), 'full');
  }
});

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'ci-feedback-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=CI', '-c', 'user.email=ci@example.test', ...args], {
      cwd,
      encoding: 'utf8',
    }).trim();
  const commit = (name, body) => {
    writeFileSync(join(cwd, name), body);
    git('add', '--', name);
    git('commit', '-qm', 'fixture');
  };
  git('init', '-q', '-b', 'main');
  commit('README.md', 'before');
  const base = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/remotes/origin/main', base);
  git('switch', '-qc', 'copy');
  return { cwd, git, commit, base };
}

test('a small latest edit cannot hide earlier code on a branch', (t) => {
  const { cwd, commit } = fixture(t);
  commit('backend.ts', 'change');
  commit('README.md', 'after');
  assert.equal(feedback(push, cwd), 'full');
});

test('new branches work, missing comparison history falls back to full', (t) => {
  const { cwd, git, commit } = fixture(t);
  commit('README.md', 'after');
  assert.equal(feedback(push, cwd), 'docs');
  git('update-ref', '-d', 'refs/remotes/origin/main');
  assert.equal(feedback(push, cwd), 'full');
});

test('only a draft with the matching merge parent can use quick PR feedback', (t) => {
  const { cwd, git, commit, base } = fixture(t);
  commit('README.md', 'after');
  git('switch', '-q', 'main');
  git('merge', '--no-ff', '-qm', 'merge', 'copy');
  const pr = { ...draft, PR_BASE_SHA: base };
  assert.equal(feedback(pr, cwd), 'docs');
  assert.equal(feedback({ ...pr, PR_BASE_SHA: 'mismatch' }, cwd), 'full');
  assert.equal(feedback({ ...pr, GITHUB_BASE_REF: 'release' }, cwd), 'full');
  assert.equal(feedback({ ...pr, PR_DRAFT: 'false' }, cwd), 'full');
});

test('main, tags, release callers, manual and unknown events always run all gates', (t) => {
  const { cwd, commit } = fixture(t);
  commit('README.md', 'after');
  for (const context of [
    { GITHUB_REF: 'refs/heads/main' },
    { GITHUB_REF: 'refs/tags/v1' },
    { GITHUB_WORKFLOW: 'Release' },
    { GITHUB_EVENT_NAME: 'workflow_dispatch' },
    { GITHUB_EVENT_NAME: 'workflow_call' },
    { GITHUB_EVENT_NAME: 'other' },
  ]) {
    assert.equal(feedback({ ...push, ...context }, cwd), 'full');
  }
});
