#!/usr/bin/env node
/**
 * BabyLog PR 模板与 pr-validation.yml 机器契约回归测试（零第三方依赖）：
 * 1. 直接从 `.github/workflows/pr-validation.yml` 提取 `validate-pr-body` 真实 inline JS 字节，
 *    通过 `node:vm` 加载生产校验核心（不复制规则副本），防止工作流与测试漂移；
 * 2. 直接解析真实 `.github/PULL_REQUEST_TEMPLATE.md`，交叉断言段名清单、checkbox 计数快照、
 *    Changelog 表头列序与未填模板的违规签名；
 * 3. 覆盖 `scripts/lib/release-meta.mjs` 为 `scripts/release.sh` 阶段 1 生成的真实 8 段 PR 正文、
 *    R1~R9 正反对抗样本、fence/HTML 注释干扰、`dependabot[bot]` 与同仓 `dev -> main` 豁免及 fork 冒充拦截；
 * 4. 校验 `pr-validation.yml` 安全红线（严禁 `actions/checkout`、最小权限、串行不取消、稳定作业显示名）
 *    与 `dependabot.yml` 的 `commit-message` 适配；
 * 5. 支持 `--self-test` 运行纯内存解析器与变异检测自检，遇未知命令行参数立即非零退出。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { renderPrepPrBody } from '../lib/release-meta.mjs';
import { extractJobBlock, extractStepBlock, listJobBlocks } from './test-workflow-execution.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(SCRIPT_DIR, '..', '..');

const WRAP_MARKER = '// ===== 评论包装 =====';
const CONTRACT_HINT = '模板与校验规则不同步，请同 PR 同步修改并核对 AGENTS.md「PR 模板与校验规则是机器契约」';

// 模板各 checkbox 段结构快照：模板增删勾选项时须同步审视规则文案并更新此快照。
const CHECKBOX_SECTION_SNAPSHOT = {
  变更类型: 7,
  影响范围: 5,
  破坏性变更: 1,
  提交前确认: 10,
};

/** 从 `pr-validation.yml` 源码提取 `check-commit-authors` 作业的纯核心助手源码供 vm 加载。 */
function extractAuthorCheckCoreSource(ymlSource) {
  const jobBody = extractJobBlock(ymlSource, 'check-commit-authors');
  const script = extractStepBlock(jobBody, 'Check commit authors linked to GitHub', 'script');
  const wrapIdx = script.indexOf(WRAP_MARKER);
  assert.notEqual(wrapIdx, -1, `check-commit-authors 脚本缺少分节横幅：${WRAP_MARKER}`);
  const corePart = script.slice(0, wrapIdx).replace(/\s+$/, '\n');
  return `${corePart}module.exports = { isSameRepoReleaseMergePr, sanitizeInlineCell, formatUnlinkedCommitRow };\n`;
}

/** 在隔离 vm 上下文中加载 `check-commit-authors` 生产核心助手。 */
function loadExtractedAuthorCheckCore(coreSource) {
  const target = { exports: {} };
  vm.runInNewContext(
    coreSource,
    { module: target, exports: target.exports },
    { filename: 'pr-validation.yml (check-commit-authors inline JS)' },
  );
  return target.exports;
}

/** 从 `pr-validation.yml` 源码提取 `validate-pr-body` 作业的完整 inline JS 脚本。 */
function extractPrBodyInlineScript(ymlSource) {
  const jobBody = extractJobBlock(ymlSource, 'validate-pr-body');
  return extractStepBlock(jobBody, 'Validate PR body against template', 'script');
}

/** 从 `pr-validation.yml` 源码提取校验核心（评论包装分节横幅之前）并附加导出语句供 vm 加载。 */
function extractPrBodyCoreSource(ymlSource) {
  const script = extractPrBodyInlineScript(ymlSource);
  const wrapIdx = script.indexOf(WRAP_MARKER);
  assert.notEqual(wrapIdx, -1, `validate-pr-body 脚本缺少分节横幅：${WRAP_MARKER}`);
  const corePart = script.slice(0, wrapIdx).replace(/\s+$/, '\n');
  return `${corePart}module.exports = { validatePrBody, evaluatePrBodyExemption, stripFences, splitSections, checkboxStats };\n`;
}

/** 在隔离 vm 上下文中加载从工作流提取出的生产校验核心，并将返回值规范化为宿主 realm 纯对象。 */
function loadExtractedPrBodyCore(coreSource) {
  const target = { exports: {} };
  vm.runInNewContext(
    coreSource,
    { module: target, exports: target.exports },
    { filename: 'pr-validation.yml (validate-pr-body inline JS)' },
  );
  const raw = target.exports;
  return {
    ...raw,
    validatePrBody: (rawBody) => structuredClone(raw.validatePrBody(rawBody)),
    evaluatePrBodyExemption: (pr) => structuredClone(raw.evaluatePrBodyExemption(pr)),
    checkboxStats: (text) => structuredClone(raw.checkboxStats(text)),
  };
}

/** 从提取的核心源码中解析 `EXPECTED_SECTIONS` 段名清单（禁止在测试中另存第二事实源）。 */
function parseExpectedSections(coreSource) {
  const m = coreSource.match(/const EXPECTED_SECTIONS = \[([\s\S]*?)\];/);
  assert.ok(m, '提取的核心源码中未找到 EXPECTED_SECTIONS 定义');
  const items = [...m[1].matchAll(/'((?:[^'\\]|\\.)*)'/g)].map((x) => x[1]);
  assert.ok(items.length > 0, 'EXPECTED_SECTIONS 解析结果为空');
  return items;
}

/** 从提取的核心源码中解析 R2 失败文案声明的变更类型选项数。 */
function parseR2TypeCount(coreSource) {
  const m = coreSource.match(/请在 (\d+) 个选项中勾选/);
  assert.ok(m, '核心源码中未找到 R2 文案的选项数（请在 N 个选项中勾选）');
  return Number(m[1]);
}

/** 解析 Markdown 模板中的全部二级标题段名（按出现顺序返回）。 */
function parseTemplateSections(templateText) {
  /** @type {string[]} */
  const names = [];
  for (const line of templateText.replace(/\r\n?/g, '\n').split('\n')) {
    const m = line.match(/^## (.*?)\s*$/);
    if (m) names.push(m[1].trim());
  }
  return names;
}

/** 按二级标题段统计模板中 checkbox 行总数。 */
function parseTemplateCheckboxCounts(templateText) {
  /** @type {Record<string, number>} */
  const counts = {};
  let current = null;
  for (const line of templateText.replace(/\r\n?/g, '\n').split('\n')) {
    const m = line.match(/^## (.*?)\s*$/);
    if (m) {
      current = m[1].trim();
      continue;
    }
    if (current && /^\s*[-*] \[( |x|X)\]/.test(line)) {
      counts[current] = (counts[current] || 0) + 1;
    }
  }
  return counts;
}

/** 解析模板 `## Changelog` 段的表头单元格列表。 */
function parseTemplateChangelogHeaders(templateText) {
  let inChangelog = false;
  for (const line of templateText.replace(/\r\n?/g, '\n').split('\n')) {
    const m = line.match(/^## (.*?)\s*$/);
    if (m) {
      inChangelog = m[1].trim() === 'Changelog';
      continue;
    }
    if (inChangelog && line.trim().startsWith('|')) {
      return line
        .trim()
        .replace(/^\||\|$/g, '')
        .split('|')
        .map((c) => c.trim());
    }
  }
  return null;
}

/** 在真实模板文本基础上按顶层段名替换正文（忽略围栏代码块内的假二级标题），用于构造精准对抗样本。 */
function fillTemplateSections(templateText, overrides) {
  const lines = templateText.replace(/\r\n?/g, '\n').split('\n');
  /** @type {string[]} */
  const out = [];
  /** @type {Set<string>} */
  const replaced = new Set();
  let fenceChar = '';
  let fenceLen = 0;
  let skipping = false;

  for (const line of lines) {
    if (!fenceChar) {
      const open = line.match(/^\s*(`{3,})[^`]*$/) || line.match(/^\s*(~{3,}).*$/);
      if (open) {
        fenceChar = open[1][0];
        fenceLen = open[1].length;
        if (!skipping) out.push(line);
        continue;
      }
      const heading = line.match(/^## (.*?)\s*$/);
      if (heading) {
        const name = heading[1].trim();
        if (Object.hasOwn(overrides, name)) {
          out.push(line, '', overrides[name], '');
          replaced.add(name);
          skipping = true;
          continue;
        }
        skipping = false;
      }
      if (!skipping) out.push(line);
    } else {
      const closeRe = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`);
      if (closeRe.test(line)) {
        fenceChar = '';
        fenceLen = 0;
      }
      if (!skipping) out.push(line);
    }
  }

  for (const section of Object.keys(overrides)) {
    assert.ok(replaced.has(section), `模板中未找到段落：## ${section}`);
  }
  return out.join('\n');
}

/** 构造一份完整的合法 8 段 PR 正文（基于真实模板填充）。 */
function buildValidPrBody(templateText, overrides = {}) {
  return fillTemplateSections(templateText, {
    变更类型: [
      '- [ ] 新特性（feat）',
      '- [ ] 问题修复（fix）',
      '- [ ] 功能优化（refactor / perf / chore / style）',
      '- [ ] 文档变更（docs）',
      '- [x] 构建、CI 或依赖升级（build / ci）',
      '- [ ] 测试（test）',
      '- [ ] 其他',
    ].join('\n'),
    影响范围: [
      '- [ ] 后端（`backend/`）',
      '- [ ] 前端（`src/` / `tests/`）',
      '- [ ] 跨端契约（前后端接口、路由或数据结构联动变更）',
      '- [ ] OpenSpec 规格（`openspec/`）',
      '- [x] 文档 / 模板 / CI',
    ].join('\n'),
    变更目的: '补齐 PR 标题、作者邮箱与 8 段正文的自动化校验契约，确保分支保护必需检查有效拦截格式缺失。',
    解决方案: '- 重写 8 段 PR 模板并新增零 Checkout 的 `pr-validation.yml` 工作流。\n- 补齐回归脚本并接入 CI 门禁。',
    测试情况:
      '- `pnpm lint:web && pnpm lint:guardrails` 全部通过。\n- `node scripts/ci/test-pr-body-validation.mjs` 全部通过。',
    Changelog: [
      '| 模块 | Changelog | Related issues |',
      '|------|-----------|----------------|',
      '| ci | 落地 8 段 PR 机器契约校验 | Closes #83 |',
    ].join('\n'),
    ...overrides,
  });
}

/** 运行纯内存解析器边界与变异检测自检（零磁盘 IO）。 */
function runSelfTest() {
  const sampleTemplate = [
    '## 变更类型',
    '### 子标题不计入二级段名',
    '- [ ] 新特性（feat）',
    '  * [x] 缩进星号复选框',
    '> - [ ] 引用块内的复选框不计入',
    '## 影响范围',
    '- [ ] 后端',
    '## Changelog',
    '| 模块 | Changelog | Related issues |',
    '|------|-----------|----------------|',
    '| | | |',
  ].join('\n');

  assert.deepEqual(parseTemplateSections(sampleTemplate), ['变更类型', '影响范围', 'Changelog']);
  assert.deepEqual(parseTemplateCheckboxCounts(sampleTemplate), { 变更类型: 2, 影响范围: 1 });
  assert.deepEqual(parseTemplateChangelogHeaders(sampleTemplate), ['模块', 'Changelog', 'Related issues']);
  assert.equal(parseTemplateChangelogHeaders('## 变更类型\n- [ ] 无 Changelog 段'), null);
  assert.equal(parseTemplateChangelogHeaders('## Changelog\n无表格文本'), null);

  const syntheticYml = [
    'jobs:',
    '  check-commit-authors:',
    '    timeout-minutes: 10',
    '    steps:',
    '      - name: Check commit authors linked to GitHub',
    '        with:',
    '          script: |',
    '            function isSameRepoReleaseMergePr() { return false; }',
    "            function sanitizeInlineCell(v) { return String(v || ''); }",
    "            function formatUnlinkedCommitRow() { return '| `a` | `b` | `c` |'; }",
    `            ${WRAP_MARKER}`,
    '            console.log("author wrap");',
    '  validate-pr-body:',
    '    timeout-minutes: 10',
    '    steps:',
    '      - name: Validate PR body against template',
    '        with:',
    '          script: |',
    "            const EXPECTED_SECTIONS = ['变更类型', '影响范围'];",
    '            function stripFences(t) { return t; }',
    '            function splitSections() { return {}; }',
    '            function checkboxStats() { return { total: 0, checked: 0 }; }',
    "            function evaluatePrBodyExemption() { return { exempt: false, reason: '' }; }",
    "            function validatePrBody() { return { violations: [{ rule: 'R2', message: '请在 2 个选项中勾选' }], advisories: [] }; }",
    `            ${WRAP_MARKER}`,
    '            console.log("wrap");',
  ].join('\n');

  const authorCore = extractAuthorCheckCoreSource(syntheticYml);
  const loadedAuthor = loadExtractedAuthorCheckCore(authorCore);
  assert.equal(typeof loadedAuthor.isSameRepoReleaseMergePr, 'function');
  assert.equal(typeof loadedAuthor.sanitizeInlineCell, 'function');
  assert.equal(typeof loadedAuthor.formatUnlinkedCommitRow, 'function');

  const coreSource = extractPrBodyCoreSource(syntheticYml);
  assert.deepEqual(parseExpectedSections(coreSource), ['变更类型', '影响范围']);
  assert.equal(parseR2TypeCount(coreSource), 2);
  const loaded = loadExtractedPrBodyCore(coreSource);
  assert.equal(typeof loaded.validatePrBody, 'function');
  assert.equal(typeof loaded.evaluatePrBodyExemption, 'function');

  // 负向自检：缺少横幅、缺少 EXPECTED_SECTIONS、缺少 R2 计数文案均须立刻抛错。
  assert.throws(() => extractAuthorCheckCoreSource(syntheticYml.replaceAll(WRAP_MARKER, '// 无横幅')), /缺少分节横幅/);
  assert.throws(() => extractPrBodyCoreSource(syntheticYml.replaceAll(WRAP_MARKER, '// 无横幅')), /缺少分节横幅/);
  assert.throws(() => parseExpectedSections('const OTHER = [];'), /未找到 EXPECTED_SECTIONS/);
  assert.throws(() => parseR2TypeCount('没有选项数提示'), /未找到 R2 文案的选项数/);
}

/** 运行全量 PR 模板与 `pr-validation.yml` 机器契约回归测试。 */
function runFullSuite(repoRoot = DEFAULT_REPO_ROOT) {
  const ymlPath = path.join(repoRoot, '.github', 'workflows', 'pr-validation.yml');
  const templatePath = path.join(repoRoot, '.github', 'PULL_REQUEST_TEMPLATE.md');
  const dependabotPath = path.join(repoRoot, '.github', 'dependabot.yml');

  const ymlSource = fs.readFileSync(ymlPath, 'utf8');
  const templateText = fs.readFileSync(templatePath, 'utf8').replace(/\r\n?/g, '\n');
  const dependabotText = fs.readFileSync(dependabotPath, 'utf8');

  const coreSource = extractPrBodyCoreSource(ymlSource);
  const { validatePrBody, evaluatePrBodyExemption } = loadExtractedPrBodyCore(coreSource);
  const authorCoreSource = extractAuthorCheckCoreSource(ymlSource);
  const { isSameRepoReleaseMergePr, sanitizeInlineCell, formatUnlinkedCommitRow } =
    loadExtractedAuthorCheckCore(authorCoreSource);

  /** @type {Array<{ name: string, fn: () => void }>} */
  const cases = [];
  const addCase = (name, fn) => {
    cases.push({ name, fn });
  };

  addCase('解析器与变异检测内存自检', () => {
    runSelfTest();
  });

  // ===== 工作流安全红线与静态契约 =====
  addCase('W1: pr-validation.yml 严禁 actions/checkout 且满足 pull_request_target 最小权限与串行并发', () => {
    const nonCommentYml = ymlSource
      .split(/\r?\n/)
      .filter((line) => !line.trim().startsWith('#'))
      .join('\n');
    assert.doesNotMatch(
      nonCommentYml,
      /actions\/checkout/,
      'pull_request_target 工作流严禁使用 actions/checkout 拉取 PR 代码',
    );
    assert.match(ymlSource, /^\s*pull_request_target:\s*$/m, 'pr-validation.yml 须监听 pull_request_target 事件');
    assert.match(
      ymlSource,
      /^\s*types:\s*\[opened,\s*reopened,\s*synchronize,\s*edited\]\s*$/m,
      'pull_request_target 须覆盖 opened/reopened/synchronize/edited 四类事件',
    );
    assert.match(
      ymlSource,
      /^\s*cancel-in-progress:\s*false\s*$/m,
      'PR 校验必须禁用 cancel-in-progress 防止 required check 停留在 cancelled',
    );
    assert.match(ymlSource, /^permissions:\s*\{\}\s*$/m, 'pr-validation.yml 顶层须声明零权限 permissions: {}');

    const expectedJobs = [
      ['validate-pr-title', 'Validate PR title'],
      ['check-commit-authors', 'Verify commit author emails'],
      ['validate-pr-body', 'Validate PR body'],
    ];
    const actualJobs = listJobBlocks(ymlSource);
    assert.deepEqual(
      actualJobs.map((j) => j.id),
      expectedJobs.map(([id]) => id),
      'pr-validation.yml 作业清单与预期不一致',
    );
    for (const [jobId, expectedName] of expectedJobs) {
      const body = extractJobBlock(ymlSource, jobId);
      assert.match(
        body,
        new RegExp(`^\\s*name:\\s*${expectedName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'm'),
        `作业 ${jobId} 显示名必须稳定为 "${expectedName}"（Rulesets 契约）`,
      );
    }
  });

  addCase('W2: Validate PR title 配置 11 种 types、24 个 BabyLog scopes 且适配 dev Squash Merge', () => {
    const titleJob = extractJobBlock(ymlSource, 'validate-pr-title');
    assert.match(titleJob, /^\s*requireScope:\s*false\s*$/m);
    assert.match(titleJob, /^\s*validateSingleCommit:\s*false\s*$/m);
    assert.match(titleJob, /^\s*validateSingleCommitMatchesPrTitle:\s*false\s*$/m);
    assert.match(titleJob, /^\s*pull-requests:\s*read\s*$/m);

    for (const type of ['feat', 'fix', 'docs', 'style', 'refactor', 'perf', 'test', 'build', 'ci', 'chore', 'revert']) {
      assert.match(titleJob, new RegExp(`^\\s+${type}\\s*$`, 'm'), `Validate PR title 缺少 type: ${type}`);
    }
    for (const scope of [
      'web',
      'ui',
      'backend',
      'auth',
      'baby',
      'records',
      'health',
      'growth',
      'dashboard',
      'vaccines',
      'export',
      'users',
      'openspec',
      'test',
      'ci',
      'workflows',
      'pr',
      'docker',
      'release',
      'docs',
      'deps',
      'deps-dev',
      'governance',
      'review',
    ]) {
      assert.match(titleJob, new RegExp(`^\\s+${scope}\\s*$`, 'm'), `Validate PR title 缺少 scope: ${scope}`);
    }
  });

  addCase('W3: Verify commit author emails 与 Validate PR body 均使用全量分页、幂等 marker 且无外部仓库硬编码', () => {
    const authorJob = extractJobBlock(ymlSource, 'check-commit-authors');
    assert.match(authorJob, /github\.paginate\(github\.rest\.pulls\.listCommits/);
    assert.match(authorJob, /github\.paginate\(github\.rest\.issues\.listComments/);
    assert.match(authorJob, /c\.user\?\.login === 'github-actions\[bot\]'/);
    assert.match(authorJob, /<!-- pr-validation-author-check -->/);
    assert.match(authorJob, /dependabot\[bot\]/);
    assert.match(authorJob, /github-actions\[bot\]/);
    assert.match(authorJob, /提交作者校验已通过/);

    const bodyJob = extractJobBlock(ymlSource, 'validate-pr-body');
    assert.match(bodyJob, /github\.paginate\(github\.rest\.issues\.listComments/);
    assert.match(bodyJob, /c\.user\?\.login === 'github-actions\[bot\]'/);
    assert.match(bodyJob, /<!-- pr-validation-body-check -->/);
    assert.doesNotMatch(ymlSource, /continew-org\/continew-admin/, '工作流提示链接不得硬编码外部参照仓库地址');
  });

  addCase('W4: dependabot.yml 为 npm/gomod/docker/github-actions 补齐 Conventional Commits 前缀与 scope', () => {
    for (const eco of ['npm', 'gomod', 'docker', 'github-actions']) {
      assert.match(dependabotText, new RegExp(`package-ecosystem:\\s*["']${eco}["']`), `dependabot.yml 缺少 ${eco}`);
    }
    const prefixMatches = dependabotText.match(/^\s*prefix:\s*"chore"\s*$/gm) || [];
    const includeScopeMatches = dependabotText.match(/^\s*include:\s*"scope"\s*$/gm) || [];
    assert.equal(prefixMatches.length, 4, 'dependabot.yml 全部 4 个生态均须声明 prefix: "chore"');
    assert.equal(includeScopeMatches.length, 4, 'dependabot.yml 全部 4 个生态均须声明 include: "scope"');
    assert.match(
      dependabotText,
      /^\s*prefix-development:\s*"chore"\s*$/m,
      'dependabot.yml npm 生态须声明 prefix-development',
    );
  });

  // ===== 真实模板 ↔ 提取规则一致性断言（C1~C5）=====
  addCase('C1: 模板段名集合与 pr-validation.yml 提取的 EXPECTED_SECTIONS 完全一致', () => {
    const fromTemplate = parseTemplateSections(templateText);
    const fromRules = parseExpectedSections(coreSource);
    assert.deepEqual(
      fromTemplate,
      fromRules,
      `${CONTRACT_HINT}\n模板: ${JSON.stringify(fromTemplate)}\n规则: ${JSON.stringify(fromRules)}`,
    );
  });

  addCase('C2: 模板「变更类型」checkbox 数量与规则 R2 文案选项数一致', () => {
    const counts = parseTemplateCheckboxCounts(templateText);
    const ruleCount = parseR2TypeCount(coreSource);
    assert.equal(counts.变更类型, ruleCount, CONTRACT_HINT);
  });

  addCase('C3: 模板各 checkbox 段数量与结构快照一致（变更类型 7 / 影响范围 5 / 破坏性变更 1 / 提交前确认 10）', () => {
    const counts = parseTemplateCheckboxCounts(templateText);
    for (const [section, expectedCount] of Object.entries(CHECKBOX_SECTION_SNAPSHOT)) {
      assert.equal(counts[section], expectedCount, `段落「${section}」checkbox 数漂移：${CONTRACT_HINT}`);
    }
  });

  addCase('C4: 模板 Changelog 表头列序与规则读取列位一致', () => {
    const headers = parseTemplateChangelogHeaders(templateText);
    assert.deepEqual(headers, ['模块', 'Changelog', 'Related issues'], CONTRACT_HINT);
  });

  addCase('C5: 未填写的真实模板过提取规则 → 违规恰为 R2/R4/R6×3/R7 且无提醒', () => {
    const res = validatePrBody(templateText);
    const actualRules = res.violations.map((v) => v.rule).sort();
    const expectedRules = [
      'R2-变更类型未勾选',
      'R4-影响范围未勾选',
      'R6-变更目的为空',
      'R6-解决方案为空',
      'R6-测试情况为空',
      'R7-Changelog表格',
    ].sort();
    assert.deepEqual(actualRules, expectedRules, CONTRACT_HINT);
    assert.deepEqual(res.advisories, [], CONTRACT_HINT);
  });

  // ===== 豁免与安全隔离回归（E1~E5，直接执行从 yml 提取的 evaluatePrBodyExemption）=====
  addCase('E1: dependabot[bot] 发起的 PR 在 Validate PR body 中显式放行', () => {
    const res = evaluatePrBodyExemption({
      user: { login: 'dependabot[bot]' },
      base: { ref: 'dev', repo: { full_name: 'nt1r/babylog' } },
      head: { ref: 'dependabot/npm_and_yarn/dev/vite-8.4.1', repo: { full_name: 'nt1r/babylog' } },
    });
    assert.equal(res.exempt, true);
    assert.match(res.reason, /dependabot\[bot\]/);
  });

  addCase('E2: 同仓 dev -> main Release PR 在 Validate PR body 中显式放行', () => {
    const res = evaluatePrBodyExemption({
      user: { login: 'nt1r' },
      base: { ref: 'main', repo: { full_name: 'nt1r/babylog' } },
      head: { ref: 'dev', repo: { full_name: 'nt1r/babylog' } },
    });
    assert.equal(res.exempt, true);
    assert.match(res.reason, /dev -> main/);
  });

  addCase('E3: 跨仓 fork 冒充 dev -> main 不得触发 Release PR 豁免', () => {
    const res = evaluatePrBodyExemption({
      user: { login: 'external-contributor' },
      base: { ref: 'main', repo: { full_name: 'nt1r/babylog' } },
      head: { ref: 'dev', repo: { full_name: 'attacker/babylog' } },
    });
    assert.equal(res.exempt, false);
  });

  addCase('E4: release/vX.Y.Z -> dev 版本准备 PR 不享有豁免，须走真实 8 段校验', () => {
    const res = evaluatePrBodyExemption({
      user: { login: 'nt1r' },
      base: { ref: 'dev', repo: { full_name: 'nt1r/babylog' } },
      head: { ref: 'release/v0.3.0', repo: { full_name: 'nt1r/babylog' } },
    });
    assert.equal(res.exempt, false);
  });

  addCase('E5: 未知 Bot 或普通人类 PR 均不豁免', () => {
    for (const login of ['nt1r', 'unknown[bot]']) {
      const res = evaluatePrBodyExemption({
        user: { login },
        base: { ref: 'dev', repo: { full_name: 'nt1r/babylog' } },
        head: { ref: 'feat/demo', repo: { full_name: 'nt1r/babylog' } },
      });
      assert.equal(res.exempt, false, `账号 ${login} 不应被静默豁免`);
    }
  });

  // ===== 提交作者校验核心安全回归（A1~A2，直接执行从 yml 提取的 check-commit-authors 核心）=====
  addCase(
    'A1: check-commit-authors 表格渲染以行内代码隔离作者名与邮箱，防 Markdown/图片/@mention 注入与超长撑破',
    () => {
      const row = formatUnlinkedCommitRow({
        sha: 'abcdef1234567890',
        commit: {
          author: {
            name: '![](https://evil.example/px) [click](https://evil.example) @nt1r `raw` | pipe\nline2',
            email: 'bad`<script>@example.com',
          },
        },
      });
      assert.match(row, /^\| `abcdef1` \| `[^`]+` \| `[^`]+` \|$/, `表格三列均须以行内代码包裹：${row}`);
      assert.ok(!row.includes('\n'), '表格行不得包含未清理换行符');
      assert.ok(row.includes('\\|'), '作者名中的管道符须转义防破表');
      assert.ok(!row.includes('<script>'), '尖括号须转义');
      assert.equal(sanitizeInlineCell('   '), '(empty)');
      const longCell = sanitizeInlineCell('a'.repeat(200));
      assert.ok(
        longCell.endsWith('...') && longCell.length === 123,
        `超长字段须截断至 120 字符 + ...：${longCell.length}`,
      );
    },
  );

  addCase('A2: check-commit-authors 仅对同仓 dev -> main 放行，拦截跨仓 fork 冒充', () => {
    assert.equal(
      isSameRepoReleaseMergePr({
        base: { ref: 'main', repo: { full_name: 'nt1r/babylog' } },
        head: { ref: 'dev', repo: { full_name: 'nt1r/babylog' } },
      }),
      true,
    );
    assert.equal(
      isSameRepoReleaseMergePr({
        base: { ref: 'main', repo: { full_name: 'nt1r/babylog' } },
        head: { ref: 'dev', repo: { full_name: 'attacker/babylog' } },
      }),
      false,
    );
  });

  // ===== scripts/release.sh 阶段 1 真实生成正文回归（R1~R2）=====
  addCase('R1: release.sh 阶段 1 生成的完整发版准备 PR 正文（bumpPkg + cutChangelog）零违规零提醒通过', () => {
    const body = renderPrepPrBody({ tag: 'v0.3.0', date: '2026-12-11', bumpPkg: true, cutChangelog: true });
    const res = validatePrBody(body);
    assert.deepEqual(res.violations, [], `预期零违规，实际：${JSON.stringify(res.violations)}`);
    assert.deepEqual(res.advisories, [], `预期零提醒，实际：${JSON.stringify(res.advisories)}`);
  });

  addCase('R2: release.sh 阶段 1 仅更新版本号或仅切分 CHANGELOG 生成的 PR 正文均零违规零提醒通过', () => {
    for (const opts of [
      { tag: 'v0.3.0-rc.1', date: '2026-12-11', bumpPkg: true, cutChangelog: false },
      { tag: 'v0.3.0', date: '2026-12-11', bumpPkg: false, cutChangelog: true },
    ]) {
      const res = validatePrBody(renderPrepPrBody(opts));
      assert.deepEqual(res.violations, [], `选项 ${JSON.stringify(opts)} 触发违规：${JSON.stringify(res.violations)}`);
      assert.deepEqual(res.advisories, [], `选项 ${JSON.stringify(opts)} 触发提醒：${JSON.stringify(res.advisories)}`);
    }
  });

  // ===== R1~R9 正反对抗样本回归（S1~S17）=====
  const validBody = buildValidPrBody(templateText);

  addCase('S1: 合法完整模板（含 CRLF 换行）→ 零违规零提醒通过', () => {
    const crlfBody = validBody.replace(/\n/g, '\r\n');
    const res = validatePrBody(crlfBody);
    assert.deepEqual(res.violations, []);
    assert.deepEqual(res.advisories, []);
  });

  addCase('S2: 变更类型多选 → 仅触发 R3 提醒级，不阻断通过', () => {
    const multiBody = buildValidPrBody(templateText, {
      变更类型: '- [x] 新特性（feat）\n- [x] 问题修复（fix）\n- [x] 测试（test）',
    });
    const res = validatePrBody(multiBody);
    assert.deepEqual(res.violations, []);
    assert.equal(res.advisories.length, 1);
    assert.equal(res.advisories[0].rule, 'R3-变更类型互斥');
    assert.ok(res.advisories[0].message.includes('3 项'));
  });

  addCase('S3: 空字符串与 null 正文 → R1 报全量 8 处缺段', () => {
    for (const input of ['', null, undefined]) {
      const res = validatePrBody(input);
      assert.equal(res.violations.length, 8);
      assert.equal(res.violations.filter((v) => v.rule === 'R1-段落完整性').length, 8);
    }
  });

  addCase('S4: 整段删除「## 解决方案」→ R1 精准报缺该段且不误伤其余段', () => {
    const missingSolution = validBody.replace(/## 解决方案[\s\S]*?(?=\n## 测试情况)/, '');
    const res = validatePrBody(missingSolution);
    assert.equal(res.violations.length, 1);
    assert.equal(res.violations[0].rule, 'R1-段落完整性');
    assert.ok(res.violations[0].message.includes('解决方案'));
  });

  addCase('S5: 破坏性变更联动（勾选且变更目的空 → 命中 R5；补全变更目的 → R5 清零）', () => {
    const brokenBreaking = buildValidPrBody(templateText, {
      破坏性变更: '- [x] 本 PR 包含破坏性变更（BREAKING CHANGE），已在变更目的中说明影响与迁移方式',
      变更目的: '<!-- 仅剩注释 -->',
    });
    const rBad = validatePrBody(brokenBreaking);
    assert.ok(rBad.violations.some((v) => v.rule === 'R5-破坏性变更联动'));
    assert.ok(rBad.violations.some((v) => v.rule === 'R6-变更目的为空'));

    const fixedBreaking = buildValidPrBody(templateText, {
      破坏性变更: '- [x] 本 PR 包含破坏性变更（BREAKING CHANGE），已在变更目的中说明影响与迁移方式',
      变更目的: '升级会话 Cookie 策略，说明迁移步骤。',
    });
    const rGood = validatePrBody(fixedBreaking);
    assert.deepEqual(rGood.violations, []);
  });

  addCase('S6: 自由文本段仅含注释、空白或代码块 → R6 全部拦截', () => {
    const onlyNoise = buildValidPrBody(templateText, {
      变更目的: '<!-- 仅注释 -->\n   ',
      解决方案: '```ts\nconst x = 1;\n```',
      测试情况: '~~~\npnpm verify\n~~~',
    });
    const res = validatePrBody(onlyNoise);
    const r6 = res.violations
      .filter((v) => v.rule.startsWith('R6-'))
      .map((v) => v.rule)
      .sort();
    assert.deepEqual(r6, ['R6-变更目的为空', 'R6-测试情况为空', 'R6-解决方案为空']);
  });

  addCase('S7: Changelog 空表、缺分隔行、空竖线行与占位符「—」均被 R7 拦截', () => {
    const badTables = [
      '无表格纯文本',
      '| 模块 | Changelog | Related issues |\n| ci | 缺分隔行 | — |',
      '| 模块 | Changelog | Related issues |\n| | | |\n| ci | 假分隔行 | — |',
      '| 模块 | Changelog | Related issues |\n|------|-----------|----------------|\n| ci |   | — |',
      '| 模块 | Changelog | Related issues |\n|------|-----------|----------------|\n| ci | — | — |',
    ];
    for (const table of badTables) {
      const res = validatePrBody(buildValidPrBody(templateText, { Changelog: table }));
      assert.ok(
        res.violations.some((v) => v.rule === 'R7-Changelog表格'),
        `非法 Changelog 表未被拦截：\n${table}`,
      );
    }
  });

  addCase('S8: R8 关联 Issue 关键词校验（拦截裸关键词与缺号，放行正规语法、跨仓格式与英文散文）', () => {
    // 负向：Related issues 列裸词、部分缺号、正文 Closes # 缺号、残留占位符 Closes #<issue号>。
    const badCases = [
      buildValidPrBody(templateText, {
        Changelog:
          '| 模块 | Changelog | Related issues |\n|------|-----------|----------------|\n| ci | 变更 | Closes |',
      }),
      buildValidPrBody(templateText, {
        Changelog:
          '| 模块 | Changelog | Related issues |\n|------|-----------|----------------|\n| ci | 变更 | Closes #83, Fixes |',
      }),
      buildValidPrBody(templateText, { 变更目的: '修复问题\n\nFixes #' }),
      buildValidPrBody(templateText, {
        Changelog:
          '| 模块 | Changelog | Related issues |\n|------|-----------|----------------|\n| ci | 变更 | Closes #<issue号> |',
      }),
    ];
    for (const sample of badCases) {
      const res = validatePrBody(sample);
      assert.ok(
        res.violations.some((v) => v.rule === 'R8-关联issue关键词'),
        '预期命中 R8-关联issue关键词',
      );
    }

    // 正向：标准 Closes #83、带冒号 Fixes: #83、带仓名 Resolves nt1r/babylog#83、占位「—」、正文英文散文。
    const goodCases = [
      buildValidPrBody(templateText, {
        Changelog:
          '| 模块 | Changelog | Related issues |\n|------|-----------|----------------|\n| ci | 变更 | Closes #83, Fixes: #82 |',
      }),
      buildValidPrBody(templateText, {
        Changelog:
          '| 模块 | Changelog | Related issues |\n|------|-----------|----------------|\n| ci | 变更 | Resolves nt1r/babylog#83 |',
      }),
      buildValidPrBody(templateText, {
        Changelog: '| 模块 | Changelog | Related issues |\n|------|-----------|----------------|\n| ci | 变更 | — |',
        变更目的: 'Fixes the login redirect loop and resolves stale cache state.',
      }),
    ];
    for (const sample of goodCases) {
      const res = validatePrBody(sample);
      assert.equal(
        res.violations.filter((v) => v.rule === 'R8-关联issue关键词').length,
        0,
        `合法关联写法被误拦：${JSON.stringify(res.violations)}`,
      );
    }
  });

  addCase('S9: fenced code block（含 4 反引号与波浪线）与 HTML 注释中的假标题/假勾选不干扰判定', () => {
    const fencedTrick = buildValidPrBody(templateText, {
      变更类型: '````markdown\n- [x] 新特性（feat）\n````\n- [ ] 新特性（feat）',
      解决方案:
        '```\n## Changelog\n| 模块 | Changelog | Related issues |\n|---|---|---|\n| fake | fake | — |\n```\n真实解决方案。',
      Changelog:
        '<!-- | 模块 | Changelog | Related issues |\n|---|---|---|\n| c | 注释内假行 | — | -->\n| 模块 | Changelog | Related issues |\n|------|-----------|----------------|\n|      |           |                |',
    });
    const res = validatePrBody(fencedTrick);
    const rules = res.violations.map((v) => v.rule).sort();
    assert.deepEqual(rules, ['R2-变更类型未勾选', 'R7-Changelog表格']);
  });

  addCase('S10: 小写标题「## changelog」按精确匹配 fail-closed 拦截', () => {
    const lowerHeading = validBody.replace('## Changelog', '## changelog');
    const res = validatePrBody(lowerHeading);
    assert.ok(res.violations.some((v) => v.rule === 'R1-段落完整性' && v.message.includes('Changelog')));
  });

  addCase('S11: 「## 提交前确认」段确认项被掏空 → R9 命中', () => {
    const emptiedConfirm = validBody.replace(/## 提交前确认[\s\S]*$/, '## 提交前确认\n\n已口头确认。');
    const res = validatePrBody(emptiedConfirm);
    assert.equal(res.violations.length, 1);
    assert.equal(res.violations[0].rule, 'R9-提交前确认');
  });

  addCase('S12: 星号列表 `* [x]` 与大写 `- [X]` 均正确计入勾选', () => {
    const altCheckboxes = buildValidPrBody(templateText, {
      变更类型: '* [X] 功能优化（refactor / perf / chore / style）',
      影响范围: '* [x] 文档 / 模板 / CI',
    });
    const res = validatePrBody(altCheckboxes);
    assert.deepEqual(res.violations, []);
    assert.deepEqual(res.advisories, []);
  });

  addCase('S13: 64KB 超长正文线性执行且判定结果一致', () => {
    const bigBody = `${validBody}\n\n<!-- padding -->${'x'.repeat(64000)}`;
    const res = validatePrBody(bigBody);
    assert.deepEqual(res.violations, []);
    assert.deepEqual(res.advisories, []);
  });

  addCase('S14: 行首单行三反引号行内代码（```cmd```）不被误判为未闭合代码块，不吞噬后续段落', () => {
    const inlineTripleBackticks = buildValidPrBody(templateText, {
      测试情况: '```pnpm lint:web && pnpm lint:guardrails``` 全部通过。',
    });
    const res = validatePrBody(inlineTripleBackticks);
    assert.deepEqual(res.violations, []);
    assert.deepEqual(res.advisories, []);
  });

  addCase('S15: 段尾英文词 fix/close/resolved 紧接下一行 ##/### 标题不跨行误触发 R8', () => {
    const crossLineHeading = buildValidPrBody(templateText, {
      变更目的: '完成边界条件 fix',
      解决方案: '说明已 resolved\n### 补充说明\n具体实现细节。',
    });
    const res = validatePrBody(crossLineHeading);
    assert.deepEqual(res.violations, []);
    assert.deepEqual(res.advisories, []);
  });

  addCase('S16: 正文包含 ## constructor / ## toString 标题时不因原型碰撞抛出 TypeError', () => {
    const protoHeadings = `${validBody}\n\n## constructor\n\n附注\n\n## toString\n\n附注`;
    const res = validatePrBody(protoHeadings);
    assert.deepEqual(res.violations, []);
    assert.deepEqual(res.advisories, []);
  });

  addCase('S17: Changelog 表格单元格含转义竖线 \\| 不发生列偏移，R7/R8 仍按正确列位校验', () => {
    const escapedPipeGood = buildValidPrBody(templateText, {
      Changelog:
        '| 模块 | Changelog | Related issues |\n|------|-----------|----------------|\n| ci | 修复 `a \\| b` 条件逻辑 | Closes #83 |',
    });
    const rGood = validatePrBody(escapedPipeGood);
    assert.deepEqual(rGood.violations, []);

    const escapedPipeBadR8 = buildValidPrBody(templateText, {
      Changelog:
        '| 模块 | Changelog | Related issues |\n|------|-----------|----------------|\n| ci | 修复 `a \\| b` 条件逻辑 | Closes |',
    });
    const rBad = validatePrBody(escapedPipeBadR8);
    assert.ok(rBad.violations.some((v) => v.rule === 'R8-关联issue关键词'));

    const escapedPipeOnlyChar = buildValidPrBody(templateText, {
      Changelog: '| 模块 | Changelog | Related issues |\n|------|-----------|----------------|\n| ci | \\| | — |',
    });
    const rOnly = validatePrBody(escapedPipeOnlyChar);
    assert.deepEqual(rOnly.violations, []);
  });

  /** @type {Array<{ name: string, error: unknown }>} */
  const failures = [];
  for (const item of cases) {
    try {
      item.fn();
    } catch (error) {
      failures.push({ name: item.name, error });
    }
  }

  if (failures.length > 0) {
    console.error(`test-pr-body-validation 失败（${failures.length}/${cases.length}）：`);
    for (const fail of failures) {
      const msg = fail.error instanceof Error ? fail.error.message : String(fail.error);
      console.error(`  - [${fail.name}] ${msg}`);
    }
    process.exit(1);
  }

  console.log(`test-pr-body-validation: ok (${cases.length} tests passed)`);
}

/** 解析命令行参数并拒绝未知选项。 */
function parseCliArgs(argv) {
  let selfTest = false;
  for (const arg of argv) {
    if (arg === '--self-test') {
      selfTest = true;
    } else {
      console.error(`test-pr-body-validation: 未知参数 "${arg}"（仅支持可选 --self-test）`);
      process.exit(1);
    }
  }
  return { selfTest };
}

const isDirectExecution = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectExecution) {
  const { selfTest } = parseCliArgs(process.argv.slice(2));
  if (selfTest) {
    runSelfTest();
    console.log('test-pr-body-validation --self-test passed');
  } else {
    runFullSuite(DEFAULT_REPO_ROOT);
  }
}
