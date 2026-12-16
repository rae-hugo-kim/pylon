// Tests for the harness-friction audit helpers (#129).
//
// Run: node --test .omp/extensions/harness/tests/harness-friction.test.mjs
//
// The skill is source-repo-only (not on the harness-sync whitelist), but this suite ships to
// consumers with the gates, so in a consumer tree it must skip, not fail — same arrangement as
// harness-skill-tune.test.mjs and docs-drift.test.mjs.
import { test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { mkdtempReal } from './helpers/real-tmpdir.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..', '..');
const scriptPath = resolve(repoRoot, '.omp/skills/harness-friction/scripts/friction.mjs');
const SOURCE_ONLY_SKIP = existsSync(scriptPath) ? false : 'harness-friction is source-repo-only; not present in consumer repos';
const test = SOURCE_ONLY_SKIP ? (name, ...rest) => nodeTest(name, { skip: SOURCE_ONLY_SKIP }, rest.at(-1)) : nodeTest;
const friction = SOURCE_ONLY_SKIP ? {} : await import(pathToFileURL(scriptPath).href);

function tmp(t, prefix) {
  const dir = mkdtempReal(prefix);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function put(root, rel, content) {
  const file = join(root, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  return file;
}

const agentMd = (name, modelLine) => `---\nname: ${name}\ndescription: ${name} agent\n${modelLine === null ? '' : `model: ${modelLine}\n`}tools: read\n---\n\nBody.\n`;

// A catalog in the shape of `omp models --kind all --json`: two chat providers and a search kind.
const catalog = {
  models: [
    { provider: 'anthropic', kind: 'chat', id: 'claude-opus-5-5', selector: 'anthropic/claude-opus-5-5' },
    { provider: 'anthropic', kind: 'chat', id: 'claude-fable-5-1', selector: 'anthropic/claude-fable-5-1' },
    { provider: 'openai-codex', kind: 'chat', id: 'gpt-6-astra', selector: 'openai-codex/gpt-6-astra' },
    { provider: 'web', kind: 'search', id: 'exa', selector: 'web/exa' },
  ],
};

const roles = { advisor: 'openai-codex/gpt-6-astra:xhigh', slow: 'anthropic/claude-fable-5-1:high', task: 'anthropic/claude-opus-5-5:high', default: 'anthropic/claude-fable-5-1:high', web: 'web/exa' };

function fixtureRepo(t) {
  const root = tmp(t, 'friction-repo-');
  put(root, '.omp/agents/argon.md', agentMd('argon', '"google-antigravity/gemini-4-argon"'));
  put(root, '.omp/agents/opus.md', agentMd('opus', '"anthropic/claude-opus-5-5"'));
  put(root, '.omp/agents/gone.md', agentMd('gone', 'anthropic/claude-nope-9'));
  put(root, '.omp/agents/advisor.md', agentMd('advisor', '"@advisor"'));
  put(root, '.omp/agents/verifier.md', agentMd('verifier', '["@task", "@default"]'));
  put(root, '.omp/agents/plain.md', agentMd('plain', null));
  // Block-list form with a trailing comment on the key line; the body names a retired provider in a table.
  put(root, '.omp/agents/blocky.md', '---\nname: blocky\ndescription: b\nmodel: # list\n  - "@task"\n  - anthropic/claude-fable-5-1 # chat\n---\n\n| member | model |\n|---|---|\n| argon | `google-antigravity/gemini-4-argon` |\n');
  put(root, '.omp/rules/routing.md', [
    '# routing',
    'The panel pins `anthropic/claude-opus-5-5` and `google-antigravity/gemini-4-argon` (third family).',
    'Paths like `docs/harness/audit.jsonl` and tags like `harness/2026.90` are not models.',
    'A level suffix is fine: `openai-codex/gpt-6-astra:xhigh`.',
    '',
  ].join('\n'));
  put(root, 'AGENTS.md', '# AGENTS\n\nRole refs such as `@advisor` are not fixed; `anthropic/claude-fable-5-1` is.\n');
  return root;
}

const releases = [
  { tagName: 'v18.13.0', url: 'u/18.13.0', body: '- Google Antigravity requests now carry request labels ([#17012](x))\n' },
  { tagName: 'v18.18.4', url: 'u/18.18.4', body: '## pi-catalog\n\n### Changed\n\n- Paused Google Antigravity, since Google may restrict accounts ([#18622](x))\n' },
];

test('models: an unresolved fixed agent model is flagged with file:line; resolved fixed values and role refs are not', (t) => {
  const result = friction.checkModelRefs({ repoRoot: fixtureRepo(t), modelsJson: catalog, rolesJson: roles, releases });
  const byEvidence = Object.fromEntries(result.findings.map((f) => [f.evidence, f]));

  const argon = byEvidence['.omp/agents/argon.md:4'];
  assert.ok(argon, 'argon pinned to a paused provider must be flagged');
  assert.equal(argon.code, 'AGENT-MODEL');
  assert.equal(argon.status, 'provider-missing');
  assert.equal(argon.ref, 'google-antigravity/gemini-4-argon');
  // Only the pause bullet is cited — the request-label bullet has no removal word.
  assert.deepEqual(argon.releases.map((r) => r.tag), ['v18.18.4']);
  assert.match(argon.releases[0].bullet, /^Paused Google Antigravity/);

  const gone = byEvidence['.omp/agents/gone.md:4'];
  assert.ok(gone, 'a missing model under a known provider must be flagged');
  assert.equal(gone.status, 'model-missing');
  assert.deepEqual(gone.releases, []);

  const agentFindings = result.findings.filter((f) => f.code === 'AGENT-MODEL').map((f) => f.evidence).sort();
  assert.deepEqual(agentFindings, ['.omp/agents/argon.md:4', '.omp/agents/gone.md:4'], 'opus (resolved), advisor/verifier (role refs) and plain (no model) are not flagged');

  const roleRefs = result.agents.find((a) => a.file === '.omp/agents/verifier.md').refs;
  assert.deepEqual(roleRefs.map((r) => [r.ref, r.status]), [['@task', 'role'], ['@default', 'role']]);
  assert.equal(roleRefs[0].target.status, 'resolved', 'a role ref reports where modelRoles points, for information');
});

test('models: prose ids in rules/AGENTS.md are checked only for known providers; paths and tags are ignored', (t) => {
  const result = friction.checkModelRefs({ repoRoot: fixtureRepo(t), modelsJson: catalog, rolesJson: roles, releases });
  const rule = result.findings.filter((f) => f.code === 'RULE-MODEL');
  assert.deepEqual(rule.map((f) => [f.evidence, f.ref]), [['.omp/rules/routing.md:2', 'google-antigravity/gemini-4-argon']]);
  assert.equal(rule[0].releases.length, 1, 'the same release citation attaches to the rule finding');
});

test('models: a fixed agent model that resolves to a non-chat catalog kind is flagged as not-chat', (t) => {
  const root = tmp(t, 'friction-kind-');
  put(root, '.omp/agents/searcher.md', agentMd('searcher', '"web/exa"'));
  const result = friction.checkModelRefs({ repoRoot: root, modelsJson: catalog, rolesJson: null, releases: [] });
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].status, 'not-chat');
  assert.equal(result.findings[0].releases.length, 0);
});

test('models: the Markdown report names the unresolved reference, its evidence and the pausing release', (t) => {
  const result = friction.checkModelRefs({ repoRoot: fixtureRepo(t), modelsJson: catalog, rolesJson: roles, releases });
  const md = friction.renderModelReport(result, { from: '18.11.1', to: '18.18.6', releasesSupplied: true });
  assert.match(md, /구간: 18\.11\.1 → 18\.18\.6/);
  assert.match(md, /\| `\.omp\/agents\/argon\.md:4` \| `google-antigravity\/gemini-4-argon` \| 고정값 \| \*\*해석 안 됨\*\* \(provider-missing\) \|/);
  assert.match(md, /\| `\.omp\/agents\/opus\.md:4` \| `anthropic\/claude-opus-5-5` \| 고정값 \| 해석됨 \|/);
  assert.match(md, /\| `\.omp\/agents\/advisor\.md:4` \| `@advisor` \| 롤 참조 \| 검사 안 함 \(modelRoles → `openai-codex\/gpt-6-astra`: 해석됨\) \|/);
  assert.match(md, /- \*\*AGENT-MODEL\*\* `\.omp\/agents\/argon\.md:4` — `google-antigravity\/gemini-4-argon`: 프로바이더 `google-antigravity`가 현재 omp 카탈로그에 없습니다\.\n {2}- v18\.18\.4: Paused Google Antigravity/);
  assert.match(md, /- \*\*AGENT-MODEL\*\* `\.omp\/agents\/gone\.md:4`[^\n]*\n {2}- \(구간 릴리스 노트에 이 프로바이더의 중지·제거 언급 없음\)/);
  assert.ok(!md.includes('릴리스 기록 없음'), 'releases were supplied, so the hint is absent');
  const noReleases = friction.renderModelReport(friction.checkModelRefs({ repoRoot: fixtureRepo(t), modelsJson: catalog, rolesJson: roles, releases: [] }));
  assert.match(noReleases, /- 릴리스 기록 없음 — `--releases-json`을 주면/);
  assert.ok(!noReleases.includes('언급 없음'), 'without releases the "no mention" line would be a false claim');
});

test('models: a clean repo reports zero findings', (t) => {
  const root = tmp(t, 'friction-clean-');
  put(root, '.omp/agents/opus.md', agentMd('opus', '"anthropic/claude-opus-5-5"'));
  put(root, '.omp/agents/rev.md', agentMd('rev', '"@slow"'));
  put(root, 'AGENTS.md', 'See `anthropic/claude-fable-5-1`.\n');
  const result = friction.checkModelRefs({ repoRoot: root, modelsJson: catalog, rolesJson: roles, releases });
  assert.deepEqual(result.findings, []);
  assert.match(friction.renderModelReport(result), /## 지적 \(0건\)\n\n해석되지 않는 고정 모델 참조가 없습니다\./);
});

test('agentModelRefs: scalar, quoted, inline-list, block-list, trailing comment and absent model lines', () => {
  assert.deepEqual(friction.agentModelRefs('---\nname: a\nmodel: "x/y"\n---\n'), { line: 3, refs: ['x/y'] });
  assert.deepEqual(friction.agentModelRefs('---\nmodel: @slow\nname: a\n---\n'), { line: 2, refs: ['@slow'] });
  assert.deepEqual(friction.agentModelRefs('---\nmodel: ["@task", "@default"]\n---\n'), { line: 2, refs: ['@task', '@default'] });
  assert.deepEqual(friction.agentModelRefs('---\nmodel: "x/y" # pinned\n---\n'), { line: 2, refs: ['x/y'] });
  assert.deepEqual(friction.agentModelRefs('---\nmodel:\n  - "@task"\n  - x/y # chat\ntools: read\n---\n'), { line: 2, refs: ['@task', 'x/y'] });
  assert.deepEqual(friction.agentModelRefs('---\nmodel:\n- "@task"\n# comment line\n\n- x/y:off\ntools: read\n---\n'), { line: 2, refs: ['@task', 'x/y:off'] }, '0-indent list with a comment and a blank line');
  assert.deepEqual(friction.agentModelRefs('---\nmodel:\ntools: read\n---\n'), { line: 2, refs: [] }, 'an empty key has no refs');
  assert.deepEqual(friction.agentModelRefs('---\nmodel: |\n  google-antigravity/gemini-4-argon\n---\n'), { line: 2, refs: ['google-antigravity/gemini-4-argon'] }, 'a literal block scalar is one reference, not an empty key');
  assert.deepEqual(friction.agentModelRefs('---\nmodel: >- # folded\n  anthropic/claude-opus-5-5\n\ntools: read\n---\n'), { line: 2, refs: ['anthropic/claude-opus-5-5'] }, 'a folded block scalar stops at the next key');
  assert.deepEqual(friction.agentModelRefs('---\nmodel: |\n---\n'), { line: 2, refs: [] }, 'an empty block scalar has no refs');
  assert.equal(friction.agentModelRefs('---\nname: a\n---\n'), null);
  assert.equal(friction.agentModelRefs('no frontmatter\nmodel: x/y\n'), null);
});

test('models: block-list agents are checked and an agent BODY naming a retired provider is flagged as AGENT-PROSE', (t) => {
  const result = friction.checkModelRefs({ repoRoot: fixtureRepo(t), modelsJson: catalog, rolesJson: roles, releases });
  const blocky = result.agents.find((a) => a.file === '.omp/agents/blocky.md');
  assert.deepEqual(blocky.refs.map((r) => [r.ref, r.status]), [['@task', 'role'], ['anthropic/claude-fable-5-1', 'resolved']]);
  const prose = result.findings.filter((f) => f.code === 'AGENT-PROSE');
  assert.deepEqual(prose.map((f) => [f.evidence, f.ref]), [['.omp/agents/blocky.md:11', 'google-antigravity/gemini-4-argon']]);
});

test('models: a retired provider named only in a rule is still checked (KNOWN_PROVIDERS floor)', (t) => {
  const root = tmp(t, 'friction-floor-');
  put(root, '.omp/agents/opus.md', agentMd('opus', '"anthropic/claude-opus-5-5"'));
  put(root, '.omp/rules/r.md', 'Third family: `google-antigravity/gemini-4-argon`.\n');
  const result = friction.checkModelRefs({ repoRoot: root, modelsJson: catalog, rolesJson: {}, releases: [] });
  assert.deepEqual(result.findings.map((f) => [f.code, f.evidence]), [['RULE-MODEL', '.omp/rules/r.md:1']]);
});

test('releaseMentions: provider name needs word boundaries and a real removal word', () => {
  const rel = (body) => [{ tagName: 'v1', url: 'u', body }];
  assert.equal(friction.releaseMentions(rel('- Fixed the webview dropdown removing items'), 'web').length, 0, '"webview" is not the web provider');
  assert.equal(friction.releaseMentions(rel('- Paused Google Antigravity'), 'google-antigravity').length, 1);
  assert.equal(friction.releaseMentions(rel('- Google Antigravity requests now carry labels'), 'google-antigravity').length, 0, 'no removal word');
  assert.equal(friction.releaseMentions(rel('- The dropdown for xai-oauth is wider'), 'xai-oauth').length, 0, '"dropdown" is not "drop"');
});

test('assertListCoversBaseline: a listing that never reaches the baseline is a truncated listing', () => {
  const ok = [{ tagName: 'v18.18.6' }, { tagName: 'v18.11.1' }];
  assert.doesNotThrow(() => friction.assertListCoversBaseline(ok, '18.11.1'));
  assert.throws(() => friction.assertListCoversBaseline([{ tagName: 'v18.18.6' }, { tagName: 'v18.12.0' }], '18.11.1'), /목록이 잘렸거나/);
});

test('models: every selector thinking suffix (incl. :inherit) is stripped; a dotted provider id in prose is a model reference', (t) => {
  const root = tmp(t, 'friction-suffix-');
  put(root, '.omp/agents/inherit.md', agentMd('inherit', '"anthropic/claude-opus-5-5:inherit"'));
  put(root, '.omp/agents/off.md', agentMd('off', '"anthropic/claude-opus-5-5:off"'));
  put(root, '.omp/rules/r.md', 'Local serving goes through `llama.cpp/qwen3-1.7b`.\n');
  const result = friction.checkModelRefs({ repoRoot: root, modelsJson: catalog, rolesJson: {}, releases: [] });
  assert.deepEqual(result.agents.map((a) => [a.file, a.refs[0].status]), [['.omp/agents/inherit.md', 'resolved'], ['.omp/agents/off.md', 'resolved']]);
  assert.deepEqual(result.findings.map((f) => [f.code, f.evidence, f.status]), [['RULE-MODEL', '.omp/rules/r.md:1', 'provider-missing']]);
});

test('releasesInRange: (baseline, to] ascending, drafts/prereleases and non-semver tags excluded', () => {
  const list = [
    { tagName: 'v18.19.0', isDraft: false, isPrerelease: false },
    { tagName: 'v18.18.6', isDraft: false, isPrerelease: false },
    { tagName: 'v18.18.4', isDraft: false, isPrerelease: false },
    { tagName: 'v18.18.5-rc.1', isDraft: false, isPrerelease: true },
    { tagName: 'v18.11.2', isDraft: false, isPrerelease: false },
    { tagName: 'v18.11.1', isDraft: false, isPrerelease: false },
    { tagName: 'v18.12.0', isDraft: true, isPrerelease: false },
    { tagName: 'nightly', isDraft: false, isPrerelease: false },
    { tagName: 'v18.9.9', isDraft: false, isPrerelease: false },
  ];
  assert.deepEqual(friction.releasesInRange(list, '18.11.1', '18.18.6').map((r) => r.tagName), ['v18.11.2', 'v18.18.4', 'v18.18.6']);
  assert.deepEqual(friction.releasesInRange(list, '18.18.6', '18.18.6'), []);
});

// Providers that joined `KNOWN_PROVIDERS` through omp 19.6.0 (#162): the 11 `omp://providers.md`
// table ids the 18.18.6 list lacked, and three named outside the tables.
const PROVIDERS_ADDED_162 = [
  'arkanecloud', 'bifrost', 'chutes', 'coralbricks-subscription', 'kiro', 'liquid', 'minimax-cn', 'modal', 'nace',
  'refuseless', 'verda', 'antigravity-cli', 'google-ai-ultra', 'kimi-code-global',
];

test('models: a rule naming a provider added through omp 19.6.0 is checked once the catalog, agents and roles no longer name it', (t) => {
  const root = tmp(t, 'friction-floor-19-');
  // `google-ai-ultra/gemini-4-neon` is the reference the harness itself would leave behind if the
  // third panel member were retired again; the others stand for any rule that names the provider.
  const refs = PROVIDERS_ADDED_162.map((id) => `${id}/${id === 'google-ai-ultra' ? 'gemini-4-neon' : 'some-model'}`);
  put(root, '.omp/rules/r.md', `${refs.map((ref) => `Panel member: \`${ref}\`.`).join('\n')}\n`);
  const result = friction.checkModelRefs({ repoRoot: root, modelsJson: catalog, rolesJson: {}, releases: [] });
  assert.deepEqual(result.findings.map((f) => [f.code, f.evidence, f.ref, f.status]), refs.map((ref, i) => ['RULE-MODEL', `.omp/rules/r.md:${i + 1}`, ref, 'provider-missing']));
});

test('models: a selector suffix on an agent model or a role target comes off — a service tier alone or beside a thinking level, :persistent — and nothing else does', (t) => {
  const root = tmp(t, 'friction-tier-');
  const suffixes = ['fast', 'ultrafast', 'slow', 'std', 'high:fast', 'fast:high', 'persistent', 'persistent:std'];
  suffixes.forEach((suffix, i) => put(root, `.omp/agents/a${i}.md`, agentMd(`a${i}`, `"openai-codex/gpt-6-astra:${suffix}"`)));
  put(root, '.omp/agents/tagged.md', agentMd('tagged', '"local/llama3.2:3b:fast"'));
  put(root, '.omp/agents/turbo.md', agentMd('turbo', '"openai-codex/gpt-6-astra:turbo"'));
  put(root, '.omp/agents/twice.md', agentMd('twice', '"openai-codex/gpt-6-astra:fast:std"'));
  const tierCatalog = { models: [...catalog.models, { provider: 'local', kind: 'chat', id: 'llama3.2:3b', selector: 'local/llama3.2:3b' }] };
  const result = friction.checkModelRefs({ repoRoot: root, modelsJson: tierCatalog, rolesJson: { advisor: 'openai-codex/gpt-6-astra:xhigh:fast' }, releases: [] });

  const agent = (name) => result.agents.find((a) => a.file === `.omp/agents/${name}.md`).refs[0];
  suffixes.forEach((suffix, i) => assert.deepEqual([agent(`a${i}`).selector, agent(`a${i}`).status], ['openai-codex/gpt-6-astra', 'resolved'], `:${suffix}`));
  assert.deepEqual([agent('tagged').selector, agent('tagged').status], ['local/llama3.2:3b', 'resolved'], 'the tier comes off; the colon inside the catalog id stays');
  assert.deepEqual(result.roles, [{ role: 'advisor', target: 'openai-codex/gpt-6-astra:xhigh:fast', status: 'resolved' }]);
  assert.deepEqual(result.findings.map((f) => [f.code, f.evidence, f.ref, f.status]), [
    ['AGENT-MODEL', '.omp/agents/turbo.md:4', 'openai-codex/gpt-6-astra:turbo', 'model-missing'],
    ['AGENT-MODEL', '.omp/agents/twice.md:4', 'openai-codex/gpt-6-astra:fast:std', 'model-missing'],
  ], ':turbo is not a selector suffix and two tiers are not a selector, so both are read as part of the id');
  assert.equal(agent('twice').selector, 'openai-codex/gpt-6-astra:fast:std', 'no half of an invalid pair comes off — the report quotes what was written');
});

test('proseModelRefs: a backticked selector is read as its model with a service tier, alone or beside a thinking level', (t) => {
  const refs = (text) => friction.proseModelRefs(text, new Set(['openai-codex'])).map((r) => r.ref);
  for (const suffix of ['', ':xhigh', ':fast', ':std', ':xhigh:fast', ':fast:xhigh', ':ultrafast:persistent', ':slow:off']) {
    assert.deepEqual(refs(`Run \`openai-codex/gpt-6-astra${suffix}\` here.`), ['openai-codex/gpt-6-astra'], suffix || '(no suffix)');
  }
  assert.deepEqual(refs('`openai-codex/gpt-6-astra:fast:std`, `openai-codex/gpt-6-astra:high:low`'), [], 'two tiers, or two levels, are not a selector');

  // End to end: a retired provider written with both suffixes is still caught by the floor.
  const root = tmp(t, 'friction-prose-tier-');
  put(root, '.omp/agents/opus.md', agentMd('opus', '"anthropic/claude-opus-5-5"'));
  put(root, '.omp/rules/r.md', 'The advisor runs `openai-codex/gpt-6-astra:xhigh:fast`; the third family ran as `google-antigravity/gemini-4-argon:high:fast`.\n');
  const result = friction.checkModelRefs({ repoRoot: root, modelsJson: catalog, rolesJson: {}, releases: [] });
  assert.deepEqual(result.findings.map((f) => [f.code, f.evidence, f.ref, f.status]), [['RULE-MODEL', '.omp/rules/r.md:1', 'google-antigravity/gemini-4-argon', 'provider-missing']]);
});

const releaseBody = [
  '## @oh-my-pi/pi-coding-agent', '', '### Added', '',
  '- Added a thing ([#1](x))',
  '  - an indented line under it',
  '- Added another thing', '',
  '### Fixed', '',
  '- Fixed the What\'s Changed link in the footer', '',
  '## What\'s Changed', '',
  '* feat: a thing by @a in https://x/pull/1',
  '- a dash line in the PR list', '',
  '## New Contributors', '',
  '- @a made their first contribution', '',
].join('\n');

test('curatedBulletCount: top-level "- " lines above the What\'s Changed heading', () => {
  assert.equal(friction.curatedBulletCount(releaseBody), 3, 'sub-bullets, the PR list and New Contributors are not curated bullets');
  assert.equal(friction.curatedBulletCount(releaseBody.replace(/\n/g, '\r\n')), 3, 'CRLF body');
  assert.equal(friction.curatedBulletCount('- one\n- two\n'), 2, 'a body without a PR list is counted to its end');
  assert.equal(friction.curatedBulletCount(''), 0);
});

test('compareVersions orders numerically, not lexically', () => {
  assert.ok(friction.compareVersions('18.9.9', '18.11.1') < 0);
  assert.ok(friction.compareVersions('v18.18.10', '18.18.9') > 0);
  assert.equal(friction.compareVersions('18.18.6', 'omp/18.18.6'), 0);
  assert.throws(() => friction.compareVersions('18.18', '18.18.6'), /버전 형식이 아닙니다/);
});

test('nextBaseline: moves the current entry into history, refuses regressions and missing report', () => {
  const current = { omp_version: '18.11.1', audited_at: '2026-10-16', report: 'r1.md', history: [{ omp_version: '18.3.0', audited_at: '2026-09-24', report: 'r0' }] };
  const next = friction.nextBaseline(current, { version: '18.18.6', report: 'r2.md', date: '2026-11-13' });
  assert.deepEqual(next, {
    omp_version: '18.18.6', audited_at: '2026-11-13', report: 'r2.md',
    history: [{ omp_version: '18.3.0', audited_at: '2026-09-24', report: 'r0' }, { omp_version: '18.11.1', audited_at: '2026-10-16', report: 'r1.md' }],
  });
  assert.throws(() => friction.nextBaseline(current, { version: '18.10.0', report: 'r.md', date: '2026-11-13' }), /낮습니다/);
  assert.throws(() => friction.nextBaseline(current, { version: '18.18.6', report: '', date: '2026-11-13' }), /--report/);
  assert.throws(() => friction.nextBaseline(current, { version: '18.11.1', report: 'r.md', date: '2026-11-13' }), /이미 기준 버전/);
  assert.throws(() => friction.nextBaseline(current, { version: '18.18.6', report: 'r.md', date: '11/13/2026' }), /--date/);
  assert.throws(() => friction.nextBaseline(current, { version: '18.18.6', report: 'missing.md', date: '2026-11-13', reportExists: () => false }), /--report 경로가 리포에 없습니다/);
  assert.throws(() => friction.nextBaseline(current, { version: '18.19.0-rc.1', report: 'r.md', date: '2026-11-13' }), /--set은 x\.y\.z/);
  assert.throws(() => friction.nextBaseline(current, { version: '18.18.6', report: 'r.md', date: '2026-13-45' }), /실제 날짜/);
});

test('CLI: releases reports each release\'s curated bullet count and the total, in the output and in releases.json', { skip: process.platform === 'win32' ? 'uses a POSIX sh stub for gh' : false }, (t) => {
  const root = tmp(t, 'friction-releases-');
  // `gh release view <tag> …` answers from a fixture directory; the listing comes from --list-json.
  chmodSync(put(root, 'bin/gh', '#!/bin/sh\n[ "$1 $2" = "release view" ] || exit 64\nexec cat "$GH_STUB_DIR/$3.json"\n'), 0o755);
  put(root, 'view/v19.5.0.json', JSON.stringify({ tagName: 'v19.5.0', url: 'u/19.5.0', body: releaseBody }));
  put(root, 'view/v19.5.1.json', JSON.stringify({ tagName: 'v19.5.1', url: 'u/19.5.1', body: '### Fixed\n\n- one\n' }));
  const listFile = put(root, 'list.json', JSON.stringify([{ tagName: 'v19.5.1' }, { tagName: 'v19.5.0' }, { tagName: 'v19.4.11' }]));
  const out = join(root, 'releases.json');
  const env = { ...process.env, PATH: `${join(root, 'bin')}${delimiter}${process.env.PATH}`, GH_STUB_DIR: join(root, 'view') };

  const run = spawnSync(process.execPath, [scriptPath, 'releases', '--from', '19.4.11', '--to', '19.5.1', '--list-json', listFile, '--out', out], { encoding: 'utf8', env });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, `구간 19.4.11 → 19.5.1: 릴리스 2개 / 읽은 수 2개 -> ${out}\n큐레이션 불릿 4개: v19.5.0 3 · v19.5.1 1\n`);
  const record = JSON.parse(readFileSync(out, 'utf8'));
  assert.deepEqual(record.releases.map((r) => [r.tagName, r.bullets]), [['v19.5.0', 3], ['v19.5.1', 1]]);
  assert.equal(record.bullets_total, 4);
  assert.equal(record.releases[0].body, releaseBody, 'the body the models check cites from is kept as received');
});

test('CLI: range reads the committed baseline and installed omp, or --from/--to; models runs on fixture inputs', (t) => {
  const root = fixtureRepo(t);
  const modelsFile = put(root, 'models.json', JSON.stringify(catalog));
  const rolesFile = put(root, 'roles.json', JSON.stringify(roles));
  const releasesFile = put(root, 'releases.json', JSON.stringify({ from: '18.11.1', to: '18.18.6', releases }));

  const range = spawnSync(process.execPath, [scriptPath, 'range', '--from', '18.11.1', '--to', '18.18.6'], { encoding: 'utf8' });
  assert.equal(range.status, 0, range.stderr);
  assert.equal(range.stdout, '기준 18.11.1 → 대상 18.18.6\n');
  const bad = spawnSync(process.execPath, [scriptPath, 'range', '--from', '18.19.0', '--to', '18.18.6'], { encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /기준 버전\(18\.19\.0\)이 대상 버전\(18\.18\.6\)보다 큽니다/);

  const baseline = JSON.parse(readFileSync(resolve(repoRoot, '.omp/skills/harness-friction/baseline.json'), 'utf8'));
  assert.match(baseline.omp_version, /^\d+\.\d+\.\d+$/, 'the committed baseline is a version');
  assert.ok(existsSync(resolve(repoRoot, baseline.report)), `baseline.report must exist: ${baseline.report}`);

  const models = spawnSync(process.execPath, [scriptPath, 'models', '--repo', root, '--models-json', modelsFile, '--roles-json', rolesFile, '--releases-json', releasesFile, '--format', 'json'], { encoding: 'utf8' });
  assert.equal(models.status, 0, models.stderr);
  const parsed = JSON.parse(models.stdout);
  assert.deepEqual(parsed.findings.map((f) => f.evidence).sort(), ['.omp/agents/argon.md:4', '.omp/agents/blocky.md:11', '.omp/agents/gone.md:4', '.omp/rules/routing.md:2']);
  const out = join(root, 'report.md');
  const md = spawnSync(process.execPath, [scriptPath, 'models', '--repo', root, '--models-json', modelsFile, '--roles-json', rolesFile, '--releases-json', releasesFile, '--out', out], { encoding: 'utf8' });
  assert.equal(md.status, 0, md.stderr);
  assert.equal(md.stdout, `지적 4건 -> ${out}\n`);
  assert.match(readFileSync(out, 'utf8'), /^# 모델 참조 생존 검사\n/);
});
