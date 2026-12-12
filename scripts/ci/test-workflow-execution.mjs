#!/usr/bin/env node
/**
 * BabyLog CI 工作流执行契约与路径分流回归测试（零第三方依赖）：
 * 1. 静态契约校验：全仓工作流与本地 Composite Action 的非本地 `uses:` 均按 40 位 hex SHA + `# vX.Y.Z` 固定，
 *    全部工作流作业均声明 `timeout-minutes`，`ci.yml` 拓扑/作业显示名/`Build Single Binary` 防误跑条件、
 *    `Web Checks` 防跳过守卫及 `dependabot.yml` 监听范围保持稳定；
 * 2. 路径归类回归：覆盖纯文档、纯前端、纯后端、跨端、仅 OpenSpec、被动 CI、活跃 CI 自验证、
 *    CI 脚本、测试脚本、未知根文件、CRLF/无尾换行、空清单、异常兜底与未知参数拒绝；
 * 3. `changed-files.sh` 真实临时 Git 仓库集成测试：覆盖 `pull_request` merge-base 净变更、
 *    非 ASCII 路径、跨目录重命名、`push` 有效范围、全零 SHA/缺基线/`workflow_dispatch` 兜底放行；
 * 4. 导出工作流解析助手与显式外部契约套件挂钩列表，供后续 PR 校验契约回归显式接入（无静默跳过）；
 * 5. 支持 `--self-test` 运行纯内存解析器正向/负向自检，遇未知命令行参数立即非零退出。
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(SCRIPT_DIR, '..', '..');

const PINNED_USES_RE =
  /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]+@[0-9a-f]{40}\s+#\s+v\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?\s*$/;
const ACTIONLINT_DIGEST_RE = /rhysd\/actionlint@sha256:[0-9a-f]{64}/;

/** 构造与宿主机 GIT_* / GITHUB_* 环境变量隔离的子进程环境，防止 pre-commit 或 CI 上下文污染临时仓库测试。 */
function buildIsolatedGitEnv(extraEnv = {}, baseEnv = process.env) {
  /** @type {Record<string, string | undefined>} */
  const cleanEnv = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (key.startsWith('GIT_') || key.startsWith('GITHUB_')) continue;
    cleanEnv[key] = value;
  }
  return {
    ...cleanEnv,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    ...extraEnv,
  };
}

/**
 * 供后续独立工作流契约回归模块显式注册的挂钩列表（禁止用文件存在性静默跳过）。
 * 每项须声明 `{ name: string, run: (repoRoot: string) => void }`。
 * @type {Array<{ name: string, run: (repoRoot: string) => void }>}
 */
export const EXTERNAL_CONTRACT_SUITES = [];

/** 计算单行前导空格缩进宽度。 */
function leadingSpaces(line) {
  const match = line.match(/^ */);
  return match ? match[0].length : 0;
}

/** 截取位于起始行缩进之下的连续块（仅跳过纯空行，遇同级或更外层非空行及注释即截止）。 */
function collectIndentedBlock(lines, startIndex) {
  const baseIndent = leadingSpaces(lines[startIndex]);
  let endIndex = lines.length;
  for (let i = startIndex + 1; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed === '') continue;
    if (leadingSpaces(lines[i]) <= baseIndent) {
      endIndex = i;
      break;
    }
  }
  return lines.slice(startIndex + 1, endIndex);
}

/** 读取指定工作流 YAML 原文（不含 `.yml` 后缀）。 */
export function readWorkflow(name, repoRoot = DEFAULT_REPO_ROOT) {
  return fs.readFileSync(path.join(repoRoot, '.github', 'workflows', `${name}.yml`), 'utf8');
}

/** 列出仓库 `.github/workflows/` 下全部 YAML 工作流文件（相对仓库根，升序）。 */
export function listWorkflowFiles(repoRoot = DEFAULT_REPO_ROOT) {
  const dir = path.join(repoRoot, '.github', 'workflows');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.ya?ml$/.test(entry.name))
    .map((entry) => path.posix.join('.github/workflows', entry.name))
    .sort();
}

/** 列出仓库 `.github/actions/` 下全部本地 Composite Action 清单文件（相对仓库根，升序）。 */
export function listActionFiles(repoRoot = DEFAULT_REPO_ROOT) {
  const dir = path.join(repoRoot, '.github', 'actions');
  if (!fs.existsSync(dir)) return [];
  /** @type {string[]} */
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    for (const candidate of ['action.yml', 'action.yaml']) {
      const full = path.join(dir, entry.name, candidate);
      if (fs.existsSync(full)) {
        files.push(path.posix.join('.github/actions', entry.name, candidate));
      }
    }
  }
  return files.sort();
}

/** 解析工作流 `jobs:` 下的全部顶层作业块，返回 `{ id, body }[]`（允许 `jobs:` 内存在列 0 分区注释）。 */
export function listJobBlocks(yamlText) {
  const lines = yamlText.split(/\r?\n/);
  const jobsHeaderIdx = lines.findIndex((line) => /^jobs:\s*(?:#.*)?$/.test(line));
  if (jobsHeaderIdx === -1) return [];

  let jobsEndIdx = lines.length;
  for (let i = jobsHeaderIdx + 1; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    if (leadingSpaces(lines[i]) === 0) {
      jobsEndIdx = i;
      break;
    }
  }
  const jobsLines = lines.slice(jobsHeaderIdx + 1, jobsEndIdx);
  /** @type {Array<{ id: string, body: string }>} */
  const jobs = [];
  let jobIndent = -1;

  for (let i = 0; i < jobsLines.length; i++) {
    const line = jobsLines[i];
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;

    const indent = leadingSpaces(line);
    if (jobIndent === -1) {
      jobIndent = indent;
    }
    if (indent !== jobIndent) continue;

    const match = trimmed.match(/^([A-Za-z0-9_-]+):\s*(?:#.*)?$/);
    if (!match) continue;

    const bodyLines = collectIndentedBlock(jobsLines, i);
    jobs.push({ id: match[1], body: bodyLines.join('\n') });
  }
  return jobs;
}

/** 提取指定 jobId 的作业正文块，不存在时抛错。 */
export function extractJobBlock(yamlText, jobId) {
  const job = listJobBlocks(yamlText).find((item) => item.id === jobId);
  assert.ok(job, `工作流缺少作业：${jobId}`);
  return job.body;
}

/** 提取具名步骤中指定键（如 `run` 或 `script`）的字面量块 `key: |`，供工作流与 PR 校验回归复用。 */
export function extractStepBlock(yamlText, stepName, key) {
  const lines = yamlText.split(/\r?\n/);
  const stepIdx = lines.findIndex((line) => line.trim() === `- name: ${stepName}`);
  assert.notEqual(stepIdx, -1, `工作流缺少步骤：${stepName}`);

  const stepBody = collectIndentedBlock(lines, stepIdx);
  const keyHeaderRe = new RegExp(`^${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:\\s*\\|[-+]?\\s*(?:#.*)?$`);
  const keyIdx = stepBody.findIndex((line) => keyHeaderRe.test(line.trim()));
  assert.notEqual(keyIdx, -1, `步骤 "${stepName}" 缺少字面量块 "${key}: |"`);

  const rawBlock = collectIndentedBlock(stepBody, keyIdx);
  while (rawBlock.length > 0 && rawBlock[rawBlock.length - 1].trim() === '') {
    rawBlock.pop();
  }
  const nonEmpty = rawBlock.filter((line) => line.trim() !== '');
  assert.ok(nonEmpty.length > 0, `步骤 "${stepName}" 的 ${key} 内容为空`);

  const minIndent = Math.min(...nonEmpty.map(leadingSpaces));
  return rawBlock.map((line) => (line.trim() === '' ? '' : line.slice(minIndent))).join('\n');
}

/** 校验单个工作流或 Action 文件内全部 `uses:` 是否遵循本地路径或 40 位 SHA + `# vX.Y.Z` 规范。 */
export function validatePinnedUses(relPath, yamlText, repoRoot = DEFAULT_REPO_ROOT) {
  /** @type {string[]} */
  const errors = [];
  const lines = yamlText.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    // 跳过字面量/折叠多行脚本块（含 `- run: |`），避免脚本正文内字符串误触发 uses 匹配。
    if (/^(?:-\s+)?[A-Za-z0-9_.-]+:\s*[|>][-+]?\s*(?:#.*)?$/.test(trimmed)) {
      const blockIndent = leadingSpaces(lines[i]);
      while (i + 1 < lines.length) {
        const nextTrimmed = lines[i + 1].trim();
        if (nextTrimmed !== '' && leadingSpaces(lines[i + 1]) <= blockIndent) break;
        i += 1;
      }
      continue;
    }

    const match = trimmed.match(/^(?:-\s+)?uses:\s*(.+)$/);
    if (!match) continue;

    const value = match[1].trim();
    const commentIdx = value.indexOf('#');
    const rawRef = (commentIdx === -1 ? value : value.slice(0, commentIdx)).trim();
    const rawComment = commentIdx === -1 ? '' : value.slice(commentIdx).trim();
    const unquotedRef = rawRef.replace(/^(['"])(.*)\1$/, '$2');

    if (unquotedRef.startsWith('./')) {
      if (repoRoot && !fs.existsSync(path.join(repoRoot, unquotedRef))) {
        errors.push(`${relPath}:${i + 1} - 本地 Action 路径不存在：${unquotedRef}`);
      }
      continue;
    }

    const normalized = rawComment ? `${unquotedRef} ${rawComment}` : unquotedRef;
    if (!PINNED_USES_RE.test(normalized)) {
      errors.push(`${relPath}:${i + 1} - 第三方 uses 未按 40 位 hex SHA + "# vX.Y.Z" 固定：${value}`);
    }
  }
  return errors;
}

/** 校验单个工作流文件内全部顶层作业均在作业顶层声明正整数 `timeout-minutes`（不接受步骤级超时冒充）。 */
export function validateJobTimeouts(relPath, yamlText) {
  /** @type {string[]} */
  const errors = [];
  const jobs = listJobBlocks(yamlText);
  if (jobs.length === 0) {
    errors.push(`${relPath} - 未解析到任何 jobs 定义`);
    return errors;
  }

  for (const job of jobs) {
    const bodyLines = job.body.split(/\r?\n/);
    const firstProp = bodyLines.find((line) => {
      const trimmed = line.trim();
      return trimmed !== '' && !trimmed.startsWith('#');
    });
    const propIndent = firstProp ? leadingSpaces(firstProp) : -1;
    let validTimeout = false;

    for (const line of bodyLines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      if (leadingSpaces(line) !== propIndent) continue;
      const match = trimmed.match(/^timeout-minutes:\s*(\d+)\s*(?:#.*)?$/);
      if (match && Number(match[1]) > 0) {
        validTimeout = true;
        break;
      }
    }

    if (!validTimeout) {
      errors.push(`${relPath} - 作业 "${job.id}" 缺少有效的正整数 timeout-minutes 声明`);
    }
  }
  return errors;
}

/** 将 `GITHUB_OUTPUT` 风格的 `key=value` 文本解析为键值对象。 */
function parseKeyValueOutput(stdout) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const eq = line.indexOf('=');
    assert.notEqual(eq, -1, `非法的键值对输出行：${line}`);
    out[line.slice(0, eq)] = line.slice(eq + 1);
  }
  return out;
}

/** 调用 `scripts/ci/detect-changes.sh` 并返回退出码、解析后的键值对及 stderr。 */
function runDetectChanges({ input = '', args = [], repoRoot = DEFAULT_REPO_ROOT }) {
  const scriptPath = path.join(repoRoot, 'scripts', 'ci', 'detect-changes.sh');
  const result = spawnSync('sh', [scriptPath, ...args], {
    input,
    encoding: 'utf8',
  });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    outputs: result.status === 0 ? parseKeyValueOutput(result.stdout) : {},
  };
}

/** 在指定临时目录执行 git 子命令（彻底隔离宿主机 GIT_* / GITHUB_* 环境变量与全局配置）。 */
function git(cwd, args, extraEnv = {}) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: buildIsolatedGitEnv({
      GIT_AUTHOR_NAME: 'BabyLog Test',
      GIT_AUTHOR_EMAIL: 'test@babylog.local',
      GIT_COMMITTER_NAME: 'BabyLog Test',
      GIT_COMMITTER_EMAIL: 'test@babylog.local',
      ...extraEnv,
    }),
  }).trim();
}

/** 在隔离环境下调用 `changed-files.sh` 并解析 stdout 键值对。 */
function runChangedFiles({ scriptPath, cwd, env = {}, args = [] }) {
  const result = spawnSync('sh', [scriptPath, ...args], {
    cwd,
    encoding: 'utf8',
    env: buildIsolatedGitEnv(env),
  });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    outputs: result.status === 0 ? parseKeyValueOutput(result.stdout) : {},
  };
}

/** 写入文件并自动创建父目录。 */
function writeRepoFile(root, relPath, content) {
  const full = path.join(root, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
}

/** 运行纯内存解析器与静态校验器边界自检（含正向防误报与负向拦截）。 */
export function runSelfTest() {
  // 1. SHA 固定校验器：合法 40 位 SHA（含引号加尾注）、本地路径、注释行及各类 run 块内文本均放行。
  const goodYaml = [
    'name: Demo',
    'jobs:',
    '  build:',
    '    timeout-minutes: 15',
    '    steps:',
    '      # uses: actions/checkout@v7',
    '      - uses: ./.github/actions/setup-web-cached',
    "      - uses: './.github/actions/setup-web-cached' # local",
    '      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1',
    '      - uses: "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1" # v7.0.1',
    '      - name: Echo sample',
    '        run: |',
    '          echo "uses: actions/checkout@v7"',
    '          uses: actions/fake@v1',
    '      - run: |',
    '          uses: actions/inline-dash@v1',
  ].join('\n');
  assert.deepEqual(validatePinnedUses('demo.yml', goodYaml, DEFAULT_REPO_ROOT), []);
  assert.deepEqual(validateJobTimeouts('demo.yml', goodYaml), []);

  // 2. SHA 固定校验器：浮动大版本、短 SHA、缺少版本注释、不配对引号与不存在的本地路径均拦截。
  const badUsesYaml = [
    'jobs:',
    '  bad:',
    '    steps:',
    '      - uses: actions/checkout@v7',
    '      - uses: actions/setup-node@8fccf151e3ba',
    '      - uses: actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9',
    '      - uses: "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1\' # v7.0.1',
    '      - uses: ./.github/actions/non-existent-action',
  ].join('\n');
  const usesErrors = validatePinnedUses('bad.yml', badUsesYaml, DEFAULT_REPO_ROOT);
  assert.equal(usesErrors.length, 5, `预期拦截 5 处违规 uses，实际：${JSON.stringify(usesErrors)}`);

  // 3. timeout-minutes 校验器：拦截缺失、非正整数、步骤级超时，以及列 0 分区注释之后的后续作业漏配。
  const badTimeoutYaml = [
    'jobs:',
    '  missing:',
    '    runs-on: ubuntu-latest',
    '  zero:',
    '    runs-on: ubuntu-latest',
    '    timeout-minutes: 0',
    '  step_only:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - name: Only step timeout',
    '        timeout-minutes: 5',
    '        run: echo ok',
    '',
    '# 列 0 分区注释不得截断后续作业扫描',
    '  after_col0_comment:',
    '    runs-on: ubuntu-latest',
    '    steps: []',
  ].join('\n');
  const timeoutErrors = validateJobTimeouts('bad-timeout.yml', badTimeoutYaml);
  assert.equal(timeoutErrors.length, 4, `预期拦截 4 处超时缺失，实际：${JSON.stringify(timeoutErrors)}`);

  // 4. 隔离环境构造器：剥离 pre-commit 与 CI 注入的 GIT_* / GITHUB_* 环境变量。
  const isolated = buildIsolatedGitEnv(
    { GITHUB_EVENT_NAME: 'pull_request' },
    {
      PATH: '/usr/bin',
      GIT_INDEX_FILE: '/repo/.git/index',
      GIT_DIR: '/repo/.git',
      GITHUB_BASE_REF: 'main',
    },
  );
  assert.equal(isolated.PATH, '/usr/bin');
  assert.equal(isolated.GIT_INDEX_FILE, undefined);
  assert.equal(isolated.GIT_DIR, undefined);
  assert.equal(isolated.GITHUB_BASE_REF, undefined);
  assert.equal(isolated.GITHUB_EVENT_NAME, 'pull_request');
  assert.equal(isolated.GIT_CONFIG_GLOBAL, '/dev/null');

  // 5. 步骤字面量块与作业块提取器：保留块内缩进与块内注释，但不吞并同级/外层后续注释。
  const stepYaml = [
    'jobs:',
    '  demo:',
    '    timeout-minutes: 10',
    '    steps:',
    '      - name: Run inline check',
    '        script: |-',
    '          // 保留块内代码与更深缩进注释',
    '          const a = 1;',
    '          if (a > 0) {',
    '            console.log(a);',
    '          }',
    '',
    '      # 同级注释属于下一个步骤，不得渗入上一步的 script 块',
    '      - name: Next step',
    '        run: echo ok',
    '',
    '  # 同级注释属于下一个作业，不得渗入 demo 作业正文',
    '  second:',
    '    timeout-minutes: 5',
    '    steps: []',
  ].join('\n');
  assert.equal(
    extractStepBlock(stepYaml, 'Run inline check', 'script'),
    ['// 保留块内代码与更深缩进注释', 'const a = 1;', 'if (a > 0) {', '  console.log(a);', '}'].join('\n'),
  );
  assert.ok(!extractJobBlock(stepYaml, 'demo').includes('同级注释属于下一个作业'));
}

/** 运行全仓静态契约、路径归类与 `changed-files.sh` 集成回归测试。 */
function runFullSuite(repoRoot = DEFAULT_REPO_ROOT) {
  /** @type {Array<{ name: string, fn: () => void }>} */
  const cases = [];
  const addCase = (name, fn) => {
    cases.push({ name, fn });
  };

  addCase('解析器与校验器内存边界自检', () => {
    runSelfTest();
  });

  addCase('全仓工作流与本地 Composite Action 的第三方 uses 均按 40 位 SHA + 版本注释固定', () => {
    const workflows = listWorkflowFiles(repoRoot);
    const actions = listActionFiles(repoRoot);
    assert.ok(workflows.includes('.github/workflows/ci.yml'), '缺少 .github/workflows/ci.yml');
    assert.ok(workflows.includes('.github/workflows/pr-validation.yml'), '缺少 .github/workflows/pr-validation.yml');
    assert.ok(workflows.includes('.github/workflows/release.yml'), '缺少 .github/workflows/release.yml');
    assert.ok(actions.includes('.github/actions/setup-go-cached/action.yml'), '缺少 setup-go-cached/action.yml');
    assert.ok(actions.includes('.github/actions/setup-web-cached/action.yml'), '缺少 setup-web-cached/action.yml');

    /** @type {string[]} */
    const allErrors = [];
    for (const rel of [...workflows, ...actions]) {
      const content = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
      allErrors.push(...validatePinnedUses(rel, content, repoRoot));
    }
    assert.deepEqual(allErrors, [], `发现未合规固定 SHA 的 uses：\n${allErrors.join('\n')}`);
  });

  addCase('全部工作流的每个作业均声明正整数 timeout-minutes', () => {
    /** @type {string[]} */
    const allErrors = [];
    for (const rel of listWorkflowFiles(repoRoot)) {
      const content = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
      allErrors.push(...validateJobTimeouts(rel, content));
    }
    assert.deepEqual(allErrors, [], `发现缺少 timeout-minutes 的作业：\n${allErrors.join('\n')}`);
  });

  addCase('ci.yml 触发条件、并发策略、作业显示名与防误跑契约', () => {
    const ci = readWorkflow('ci', repoRoot);

    assert.match(ci, /^\s*workflow_dispatch:\s*$/m, 'ci.yml 须支持 workflow_dispatch 手动触发');
    assert.doesNotMatch(ci, /^\s*paths(?:-ignore)?:\s*$/m, 'ci.yml 顶层禁止使用 paths/paths-ignore 过滤');
    assert.match(
      ci,
      /^\s*cancel-in-progress:\s*\$\{\{\s*github\.event_name == 'pull_request'\s*\}\}\s*$/m,
      'ci.yml concurrency 仅允许取消 pull_request 过期运行，不得取消主干 push',
    );

    const expectedJobs = [
      ['detect', 'Detect Changes'],
      ['lint-workflows', 'Lint Workflows'],
      ['guardrails', 'Guardrails & OpenSpec'],
      ['web', 'Web Checks'],
      ['backend', 'Go Lint & Tests'],
      ['backend-race', 'Go Race Tests'],
      ['build', 'Build Single Binary'],
      ['test-change-advisory', 'Test Change Advisory'],
    ];

    const actualJobs = listJobBlocks(ci);
    assert.deepEqual(
      actualJobs.map((j) => j.id),
      expectedJobs.map(([id]) => id),
      'ci.yml 作业清单与预期拓扑不一致',
    );

    for (const [jobId, expectedName] of expectedJobs) {
      const body = extractJobBlock(ci, jobId);
      assert.match(
        body,
        new RegExp(`^\\s*name:\\s*${expectedName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'm'),
        `作业 ${jobId} 显示名必须稳定为 "${expectedName}"（Rulesets 契约）`,
      );
    }

    // 校验 Detect Changes 完整历史拉取与脚本调用。
    const detectJob = extractJobBlock(ci, 'detect');
    assert.match(detectJob, /^\s*fetch-depth:\s*0\s*$/m, 'detect 作业 checkout 须使用 fetch-depth: 0');
    assert.match(detectJob, /sh \.\/scripts\/ci\/changed-files\.sh >> "\$GITHUB_OUTPUT"/);

    // 校验 Lint Workflows 使用 digest 固定的 actionlint 且保持启用内置 ShellCheck。
    const lintJob = extractJobBlock(ci, 'lint-workflows');
    assert.match(lintJob, ACTIONLINT_DIGEST_RE, 'Lint Workflows 须按 sha256 摘要固定 rhysd/actionlint 镜像');
    assert.doesNotMatch(lintJob, /-shellcheck=/, 'Lint Workflows 须保持启用 actionlint 内置 ShellCheck');
    assert.match(lintJob, /shellcheck scripts\/ci\/\*\.sh/);
    assert.match(lintJob, /node scripts\/ci\/test-workflow-execution\.mjs/);
    assert.match(lintJob, /node scripts\/ci\/test-pr-body-validation\.mjs/);

    // 校验 Guardrails & OpenSpec 跳过前端依赖安装并直接运行静态门禁。
    const guardrailsJob = extractJobBlock(ci, 'guardrails');
    assert.match(guardrailsJob, /^\s*install-deps:\s*"false"\s*$/m);
    assert.match(guardrailsJob, /^\s*install-openspec:\s*"true"\s*$/m);
    assert.match(guardrailsJob, /\.\/scripts\/lint-guardrails\.sh/);

    // 校验 Web Checks 保留前端防跳过守卫（不回退为裸 pnpm test:web）。
    const webJob = extractJobBlock(ci, 'web');
    assert.match(webJob, /^\s*run:\s*pnpm test:web:guard\s*$/m, 'Web Checks 必须执行 pnpm test:web:guard');
    assert.doesNotMatch(webJob, /^\s*run:\s*pnpm test:web\s*$/m, 'Web Checks 不得回退为无守卫的 pnpm test:web');

    // 校验 Build Single Binary 防误跑完整条件表达式、artifact 复用与兜底前端构建。
    const buildJob = extractJobBlock(ci, 'build');
    assert.match(buildJob, /^\s*needs:\s*\[detect,\s*guardrails,\s*web,\s*backend\]\s*$/m);
    const ifMatch = buildJob.match(/^\s*if:\s*(.+)$/m);
    assert.ok(ifMatch, 'Build Single Binary 缺少 if 条件');
    const normalizedBuildIf = ifMatch[1].replace(/\s+/g, ' ').trim();
    assert.equal(
      normalizedBuildIf,
      `\${{ always() && needs.detect.result == 'success' && !contains(needs.*.result, 'failure') && !contains(needs.*.result, 'cancelled') && (needs.detect.outputs.backend == 'true' || github.event_name == 'push' || github.base_ref == 'main') }}`,
      'Build Single Binary 的防误跑 if 完整表达式不得被误改',
    );
    assert.match(buildJob, /if:\s*needs\.web\.result == 'success'/);
    assert.match(buildJob, /if:\s*needs\.web\.result != 'success'/);
    assert.match(buildJob, /\.\/scripts\/smoke-binary\.sh \.\/bin\/babylog/);

    // 校验 Test Change Advisory 仅在 PR 且触及前后端代码时执行，并持有最小 pull-requests: read 权限。
    const advisoryJob = extractJobBlock(ci, 'test-change-advisory');
    assert.match(
      advisoryJob,
      /if:\s*github\.event_name == 'pull_request' && \(needs\.detect\.outputs\.web == 'true' \|\| needs\.detect\.outputs\.backend == 'true'\)/,
    );
    assert.match(advisoryJob, /^\s*pull-requests:\s*read\s*$/m);
  });

  addCase('dependabot.yml 覆盖根 workflows 与两个本地 Composite Action', () => {
    const dep = fs.readFileSync(path.join(repoRoot, '.github', 'dependabot.yml'), 'utf8');
    assert.match(dep, /package-ecosystem:\s*["']?github-actions["']?/);
    for (const dir of ['/', '/.github/actions/setup-go-cached', '/.github/actions/setup-web-cached']) {
      assert.ok(dep.includes(`"${dir}"`) || dep.includes(`'${dir}'`), `dependabot.yml 缺少监听目录：${dir}`);
    }
  });

  // detect-changes.sh 路径归类矩阵回归测试。
  const detectMatrix = [
    {
      label: '纯文档改动跳过全部重型构建与测试',
      files: ['docs/testing-guide.md', 'README.md', 'AGENTS.md', '.agents/skills/grilling/SKILL.md', 'LICENSE'],
      expected: {
        web: 'false',
        backend: 'false',
        guardrails: 'false',
        infra: 'false',
        test_scripts: 'false',
        docs: 'true',
        categories: 'docs',
      },
    },
    {
      label: '纯前端改动触发 web + guardrails，跳过 backend',
      files: ['src/routes/_app/index.tsx', 'tests/lib/entry-guard.test.ts', 'package.json', 'vite.config.ts'],
      expected: {
        web: 'true',
        backend: 'false',
        guardrails: 'true',
        infra: 'false',
        test_scripts: 'false',
        docs: 'false',
        categories: 'web,guardrails',
      },
    },
    {
      label: '纯后端改动触发 backend + guardrails，跳过 web',
      files: ['backend/internal/records/store.go', 'backend/cmd/babylog/serve.go'],
      expected: {
        web: 'false',
        backend: 'true',
        guardrails: 'true',
        infra: 'false',
        test_scripts: 'false',
        docs: 'false',
        categories: 'backend,guardrails',
      },
    },
    {
      label: '跨端改动同时触发 web + backend + guardrails',
      files: ['src/lib/http.ts', 'backend/internal/auth/handler.go'],
      expected: {
        web: 'true',
        backend: 'true',
        guardrails: 'true',
        infra: 'false',
        test_scripts: 'false',
        docs: 'false',
        categories: 'web,backend,guardrails',
      },
    },
    {
      label: '仅 OpenSpec 规格 Markdown 归入 guardrails（不被 *.md 误判为纯文档）',
      files: ['openspec/specs/daily-records/spec.md', 'openspec/config.yaml'],
      expected: {
        web: 'false',
        backend: 'false',
        guardrails: 'true',
        infra: 'false',
        test_scripts: 'false',
        docs: 'false',
        categories: 'guardrails',
      },
    },
    {
      label: '仅门禁与 Hook 配置触发 guardrails',
      files: ['.opencodereview/rule.json', '.githooks/pre-commit', 'scripts/check-comments.mjs'],
      expected: {
        web: 'false',
        backend: 'false',
        guardrails: 'true',
        infra: 'false',
        test_scripts: 'false',
        docs: 'false',
        categories: 'guardrails',
      },
    },
    {
      label: '被动 .github/* 配置与 PR 模板仅触发 infra（不被 *.md 吞并）',
      files: ['.github/dependabot.yml', '.github/workflows/release.yml', '.github/PULL_REQUEST_TEMPLATE.md'],
      expected: {
        web: 'false',
        backend: 'false',
        guardrails: 'false',
        infra: 'true',
        test_scripts: 'false',
        docs: 'false',
        categories: 'infra',
      },
    },
    {
      label: '修改 ci.yml 触发全链路自验证',
      files: ['.github/workflows/ci.yml'],
      expected: {
        web: 'true',
        backend: 'true',
        guardrails: 'true',
        infra: 'true',
        test_scripts: 'false',
        docs: 'false',
        categories: 'web,backend,guardrails,infra',
      },
    },
    {
      label: '修改 setup-web-cached 触发 infra + web + guardrails',
      files: ['.github/actions/setup-web-cached/action.yml'],
      expected: {
        web: 'true',
        backend: 'false',
        guardrails: 'true',
        infra: 'true',
        test_scripts: 'false',
        docs: 'false',
        categories: 'web,guardrails,infra',
      },
    },
    {
      label: '修改 setup-go-cached 触发 infra + backend',
      files: ['.github/actions/setup-go-cached/action.yml'],
      expected: {
        web: 'false',
        backend: 'true',
        guardrails: 'false',
        infra: 'true',
        test_scripts: 'false',
        docs: 'false',
        categories: 'backend,infra',
      },
    },
    {
      label: '修改 scripts/ci/* 同时触发 infra + guardrails',
      files: ['scripts/ci/detect-changes.sh'],
      expected: {
        web: 'false',
        backend: 'false',
        guardrails: 'true',
        infra: 'true',
        test_scripts: 'false',
        docs: 'false',
        categories: 'guardrails,infra',
      },
    },
    {
      label: '仅前端测试守卫脚本触发 web + guardrails + test_scripts',
      files: ['scripts/check-web-test-guard.mjs'],
      expected: {
        web: 'true',
        backend: 'false',
        guardrails: 'true',
        infra: 'false',
        test_scripts: 'true',
        docs: 'false',
        categories: 'web,guardrails,test_scripts',
      },
    },
    {
      label: '仅后端测试/冒烟脚本触发 backend + guardrails + test_scripts',
      files: ['scripts/check-go-coverage.mjs', 'scripts/smoke-binary.sh'],
      expected: {
        web: 'false',
        backend: 'true',
        guardrails: 'true',
        infra: 'false',
        test_scripts: 'true',
        docs: 'false',
        categories: 'backend,guardrails,test_scripts',
      },
    },
    {
      label: '双端共用测试基线/提醒脚本触发双端 + guardrails + test_scripts',
      files: ['scripts/test-guard-baseline.json', 'scripts/check-pr-test-advisory.mjs'],
      expected: {
        web: 'true',
        backend: 'true',
        guardrails: 'true',
        infra: 'false',
        test_scripts: 'true',
        docs: 'false',
        categories: 'web,backend,guardrails,test_scripts',
      },
    },
    {
      label: '跨端运行时与容器配置（含 compose*.yaml 通配）触发 web + backend + guardrails',
      files: ['.node-version', 'Dockerfile', 'compose.override.yaml'],
      expected: {
        web: 'true',
        backend: 'true',
        guardrails: 'true',
        infra: 'false',
        test_scripts: 'false',
        docs: 'false',
        categories: 'web,backend,guardrails',
      },
    },
    {
      label: '未知根文件保守归入 guardrails + backend 防静默漏检',
      files: ['unexpected-root-config.toml'],
      expected: {
        web: 'false',
        backend: 'true',
        guardrails: 'true',
        infra: 'false',
        test_scripts: 'false',
        docs: 'false',
        categories: 'other',
      },
    },
  ];

  for (const item of detectMatrix) {
    addCase(`detect-changes.sh: ${item.label}`, () => {
      const res = runDetectChanges({ input: `${item.files.join('\n')}\n`, repoRoot });
      assert.equal(res.status, 0, res.stderr);
      assert.deepEqual(res.outputs, item.expected);
    });
  }

  addCase('detect-changes.sh: 兼容 CRLF、前导 ./ 与无尾换行输入', () => {
    const res = runDetectChanges({ input: './src/main.tsx\r\n./docs/guide.md', repoRoot });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.outputs.web, 'true');
    assert.equal(res.outputs.guardrails, 'true');
    assert.equal(res.outputs.docs, 'true');
    assert.equal(res.outputs.backend, 'false');
  });

  addCase('detect-changes.sh: 空清单跳过全部作业', () => {
    const res = runDetectChanges({ input: '\n\r\n', repoRoot });
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(res.outputs, {
      web: 'false',
      backend: 'false',
      guardrails: 'false',
      infra: 'false',
      test_scripts: 'false',
      docs: 'false',
      categories: 'empty',
    });
  });

  addCase('detect-changes.sh: --all 兜底全类别为 true 且未知参数返回非零', () => {
    const allRes = runDetectChanges({ args: ['--all'], repoRoot });
    assert.equal(allRes.status, 0, allRes.stderr);
    assert.deepEqual(allRes.outputs, {
      web: 'true',
      backend: 'true',
      guardrails: 'true',
      infra: 'true',
      test_scripts: 'true',
      docs: 'true',
      categories: 'default-all',
    });

    const badRes = runDetectChanges({ args: ['--unknown-flag'], repoRoot });
    assert.notEqual(badRes.status, 0, 'detect-changes.sh 遇到未知参数必须非零退出');
  });

  addCase('changed-files.sh: PR merge-base 净变更、非 ASCII 路径、跨目录搬移、push 与异常兜底', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'babylog-ci-changed-files-'));
    try {
      const originDir = path.join(tmpRoot, 'origin.git');
      const workDir = path.join(tmpRoot, 'work');
      const changedFilesScript = path.join(repoRoot, 'scripts', 'ci', 'changed-files.sh');

      fs.mkdirSync(originDir, { recursive: true });
      git(originDir, ['init', '--bare', '-b', 'dev']);

      git(tmpRoot, ['clone', originDir, workDir]);
      git(workDir, ['checkout', '-b', 'dev']);
      writeRepoFile(workDir, 'README.md', '# init\n');
      writeRepoFile(workDir, 'backend/old.go', 'package demo\n');
      git(workDir, ['add', '.']);
      git(workDir, ['commit', '-m', 'init']);
      git(workDir, ['push', '-u', 'origin', 'dev']);
      const baseCommit = git(workDir, ['rev-parse', 'HEAD']);

      // 场景 1：PR 仅改文档，期间 origin/dev 合入了后端提交；PR 合并提交的净变更须仅命中 docs。
      git(workDir, ['checkout', '-b', 'feat-docs']);
      writeRepoFile(workDir, 'docs/中文说明.md', '# 说明\n');
      git(workDir, ['add', '.']);
      git(workDir, ['commit', '-m', 'docs only']);
      const prHeadCommit = git(workDir, ['rev-parse', 'HEAD']);

      git(workDir, ['checkout', 'dev']);
      writeRepoFile(workDir, 'backend/server.go', 'package server\n');
      git(workDir, ['add', '.']);
      git(workDir, ['commit', '-m', 'dev backend advance']);
      git(workDir, ['push', 'origin', 'dev']);
      const advancedDevCommit = git(workDir, ['rev-parse', 'HEAD']);

      git(workDir, ['checkout', '--detach', advancedDevCommit]);
      git(workDir, ['merge', '--no-ff', prHeadCommit, '-m', 'simulated PR merge ref']);

      const prDocsRes = runChangedFiles({
        scriptPath: changedFilesScript,
        cwd: workDir,
        env: { GITHUB_EVENT_NAME: 'pull_request', GITHUB_BASE_REF: 'dev' },
      });
      assert.equal(prDocsRes.status, 0, prDocsRes.stderr);
      assert.equal(prDocsRes.outputs.docs, 'true');
      assert.equal(prDocsRes.outputs.backend, 'false', 'origin/dev 独立提交不得污染 PR 净变更分类');
      assert.equal(prDocsRes.outputs.web, 'false');

      // 场景 2：跨目录搬移文件（backend/old.go -> docs/old.md）须因 --no-renames 同时命中 backend 与 docs。
      git(workDir, ['checkout', '-B', 'feat-move', advancedDevCommit]);
      fs.mkdirSync(path.join(workDir, 'docs'), { recursive: true });
      git(workDir, ['mv', 'backend/old.go', 'docs/old.md']);
      git(workDir, ['commit', '-m', 'move backend file to docs']);

      const prMoveRes = runChangedFiles({
        scriptPath: changedFilesScript,
        cwd: workDir,
        env: { GITHUB_EVENT_NAME: 'pull_request', GITHUB_BASE_REF: 'dev' },
      });
      assert.equal(prMoveRes.status, 0, prMoveRes.stderr);
      assert.equal(prMoveRes.outputs.backend, 'true', '从 backend/ 移出文件必须触发 backend 检查');
      assert.equal(prMoveRes.outputs.docs, 'true');

      // 场景 3：push 事件正常区间（before..GITHUB_SHA）仅命中前端改动。
      git(workDir, ['checkout', 'dev']);
      writeRepoFile(workDir, 'src/app.ts', 'export const ok = true;\n');
      git(workDir, ['add', '.']);
      git(workDir, ['commit', '-m', 'frontend push']);
      const pushAfterCommit = git(workDir, ['rev-parse', 'HEAD']);
      const pushEventPath = path.join(tmpRoot, 'push-event.json');
      fs.writeFileSync(pushEventPath, JSON.stringify({ before: advancedDevCommit }), 'utf8');

      const pushRes = runChangedFiles({
        scriptPath: changedFilesScript,
        cwd: workDir,
        env: {
          GITHUB_EVENT_NAME: 'push',
          GITHUB_EVENT_PATH: pushEventPath,
          GITHUB_SHA: pushAfterCommit,
        },
      });
      assert.equal(pushRes.status, 0, pushRes.stderr);
      assert.equal(pushRes.outputs.web, 'true');
      assert.equal(pushRes.outputs.guardrails, 'true');
      assert.equal(pushRes.outputs.backend, 'false');

      // 场景 4：push 全零/非法选项型 before、PR 缺基线与 workflow_dispatch 均须 fail-open 全类别放行且退出码为 0。
      const zeroEventPath = path.join(tmpRoot, 'zero-push.json');
      fs.writeFileSync(zeroEventPath, JSON.stringify({ before: '0000000000000000000000000000000000000000' }), 'utf8');
      const malformedEventPath = path.join(tmpRoot, 'malformed-push.json');
      fs.writeFileSync(malformedEventPath, JSON.stringify({ before: '--help' }), 'utf8');
      for (const fallbackEnv of [
        { GITHUB_EVENT_NAME: 'push', GITHUB_EVENT_PATH: zeroEventPath, GITHUB_SHA: baseCommit },
        { GITHUB_EVENT_NAME: 'push', GITHUB_EVENT_PATH: malformedEventPath, GITHUB_SHA: baseCommit },
        { GITHUB_EVENT_NAME: 'pull_request', GITHUB_BASE_REF: 'non-existent-base' },
        { GITHUB_EVENT_NAME: 'workflow_dispatch' },
      ]) {
        const fbRes = runChangedFiles({
          scriptPath: changedFilesScript,
          cwd: workDir,
          env: fallbackEnv,
        });
        assert.equal(fbRes.status, 0, fbRes.stderr);
        assert.equal(fbRes.outputs.categories, 'default-all');
        assert.equal(fbRes.outputs.web, 'true');
        assert.equal(fbRes.outputs.backend, 'true');
        assert.equal(fbRes.outputs.guardrails, 'true');
        assert.equal(fbRes.outputs.infra, 'true');
        assert.equal(fbRes.outputs.test_scripts, 'true');
      }

      // 场景 5：分类器本身损坏返回非零时，fallback_all 仍须内联输出完整 default-all 且以状态码 0 退出。
      const brokenDir = path.join(tmpRoot, 'broken-ci');
      fs.mkdirSync(brokenDir, { recursive: true });
      const copiedChangedFiles = path.join(brokenDir, 'changed-files.sh');
      fs.copyFileSync(changedFilesScript, copiedChangedFiles);
      fs.writeFileSync(
        path.join(brokenDir, 'detect-changes.sh'),
        '#!/bin/sh\nprintf "web=corrupted\\n"\nexit 1\n',
        'utf8',
      );
      const brokenRes = runChangedFiles({
        scriptPath: copiedChangedFiles,
        cwd: workDir,
        env: { GITHUB_EVENT_NAME: 'workflow_dispatch' },
      });
      assert.equal(brokenRes.status, 0, brokenRes.stderr);
      assert.deepEqual(brokenRes.outputs, {
        web: 'true',
        backend: 'true',
        guardrails: 'true',
        infra: 'true',
        test_scripts: 'true',
        docs: 'true',
        categories: 'default-all',
      });

      // 场景 6：未知命令行参数必须非零退出。
      const badArgRes = runChangedFiles({
        scriptPath: changedFilesScript,
        cwd: workDir,
        args: ['--unknown-flag'],
      });
      assert.notEqual(badArgRes.status, 0, 'changed-files.sh 遇到未知参数必须非零退出');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  // 执行通过 EXTERNAL_CONTRACT_SUITES 显式注册的扩展契约测试套件。
  for (const suite of EXTERNAL_CONTRACT_SUITES) {
    addCase(`外部契约套件: ${suite.name}`, () => {
      suite.run(repoRoot);
    });
  }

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
    console.error(`test-workflow-execution 失败（${failures.length}/${cases.length}）：`);
    for (const fail of failures) {
      const msg = fail.error instanceof Error ? fail.error.message : String(fail.error);
      console.error(`  - [${fail.name}] ${msg}`);
    }
    process.exit(1);
  }

  console.log(`test-workflow-execution: ok (${cases.length} tests passed)`);
}

/** 解析命令行参数并拒绝未知选项。 */
function parseCliArgs(argv) {
  let selfTest = false;
  for (const arg of argv) {
    if (arg === '--self-test') {
      selfTest = true;
    } else {
      console.error(`test-workflow-execution: 未知参数 "${arg}"（仅支持可选 --self-test）`);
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
    console.log('test-workflow-execution --self-test passed');
  } else {
    runFullSuite(DEFAULT_REPO_ROOT);
  }
}
