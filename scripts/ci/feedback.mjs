import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const docs = /^(?:README|docs\/(?:[\w-]+\/)*[\w.-]+)\.md$/;
const web =
  /^apps\/web\/src\/(?:styles\/[\w-]+\.css|components\/(?:[\w-]+\/)*[\w-]+\.module\.css|i18n\/(?:[\w-]+-)?messages\.ts)$/;

// Raw, NUL-delimited records retain file modes and unusual filenames. With
// renames disabled, a move always includes a deletion and requires full CI.
export function classify(raw) {
  const fields = raw.split('\0');
  if (fields.pop() !== '' || !fields.length || fields.length % 2) return 'full';
  let profile = 'docs';
  for (let i = 0; i < fields.length; i += 2) {
    const path = fields[i + 1];
    if (!/^:(000000|100644) 100644 [a-f0-9]+ [a-f0-9]+ [AM]$/.test(fields[i])) return 'full';
    if (web.test(path)) profile = 'web';
    else if (!docs.test(path)) return 'full';
  }
  return profile;
}

export function feedback(env, cwd) {
  // Reusable calls inherit their caller's event and workflow name.
  if (env.GITHUB_WORKFLOW !== 'CI') return 'full';
  const push =
    env.GITHUB_EVENT_NAME === 'push' &&
    env.GITHUB_REF?.startsWith('refs/heads/') &&
    env.GITHUB_REF !== 'refs/heads/main';
  const draft =
    env.GITHUB_EVENT_NAME === 'pull_request' &&
    env.PR_DRAFT === 'true' &&
    env.GITHUB_BASE_REF === 'main';
  if (!push && !draft) return 'full';

  try {
    const git = (...args) =>
      execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    // Compare the entire branch, or the actual PR merge tree with its base.
    // Never classify only the tip commit or a truncated list of API results.
    const base = push
      ? git('merge-base', 'refs/remotes/origin/main', 'HEAD').trim()
      : git('rev-parse', 'HEAD^1').trim();
    if (draft && base !== env.PR_BASE_SHA) return 'full';
    return classify(git('diff', '--raw', '--no-renames', '-z', base, 'HEAD', '--'));
  } catch {
    console.warn('Could not determine all changed paths. Running full CI.');
    return 'full';
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const profile = feedback(process.env, process.cwd());
  appendFileSync(process.env.GITHUB_OUTPUT, `profile=${profile}\n`);
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `Selected CI profile: **${profile}**\n`);
}
