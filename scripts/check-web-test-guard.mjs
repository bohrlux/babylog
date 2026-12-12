#!/usr/bin/env node
/**
 * BabyLog 前端 L1 Vitest 测试防静默跳过与禁 `.only` 守卫：
 * 1. 通过 `pnpm exec vitest run --allowOnly=false --reporter=json --outputFile=<tmp>` 在系统临时目录产出 JSON 报告并自动清理；
 * 2. 校验零失败、零跳过（pending）、零待办（todo），且通过用例数不低于 `scripts/test-guard-baseline.json` 基线；
 * 3. 支持 `--self-test` 运行纯内存边界自检，遇到未知命令行选项立即非零退出。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
const DEFAULT_BASELINE_PATH = path.join(REPO_ROOT, 'scripts', 'test-guard-baseline.json');

/** 判断值是否为普通 JSON 对象（排除 null 与数组）。 */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 校验并提取前端 Vitest 测试守卫基线配置。 */
export function parseWebGuardBaseline(raw) {
  if (!isPlainObject(raw) || !isPlainObject(raw.web)) {
    throw new Error('基线文件缺少有效的 web 配置段');
  }
  const { minPassed } = raw.web;
  if (!Number.isInteger(minPassed) || minPassed <= 0) {
    throw new Error('web.minPassed 必须为正整数');
  }
  return { minPassed };
}

/** 解析并校验 Vitest JSON 报告与进程退出码，识别跳过、todo、失败与用例数回落。 */
export function evaluateWebTestReport(report, baseline, exitCode) {
  /** @type {string[]} */
  const errors = [];

  if (exitCode !== 0) {
    errors.push(`vitest 执行退出码非零（exit=${exitCode}，可能存在失败用例或孤立 .only）`);
  }
  if (!isPlainObject(report)) {
    errors.push('未产出有效的 Vitest JSON 报告');
    return {
      ok: false,
      errors,
      stats: { passed: 0, failed: 0, pending: 0, todo: 0, total: 0, suites: 0 },
      skippedNames: [],
      failedNames: [],
    };
  }

  const numPassedTests = Number(report.numPassedTests ?? 0);
  const numFailedTests = Number(report.numFailedTests ?? 0);
  const numPendingTests = Number(report.numPendingTests ?? 0);
  const numTodoTests = Number(report.numTodoTests ?? 0);
  const numTotalTests = Number(report.numTotalTests ?? 0);
  const numFailedTestSuites = Number(report.numFailedTestSuites ?? 0);
  const numTotalTestSuites = Number(report.numTotalTestSuites ?? 0);

  /** @type {string[]} */
  const skippedNames = [];
  /** @type {string[]} */
  const failedNames = [];

  if (Array.isArray(report.testResults)) {
    for (const suite of report.testResults) {
      if (!isPlainObject(suite) || !Array.isArray(suite.assertionResults)) continue;
      const suiteLabel = typeof suite.name === 'string' ? path.basename(suite.name) : 'unknown';
      for (const item of suite.assertionResults) {
        if (!isPlainObject(item)) continue;
        const title = String(item.fullName || item.title || 'unnamed');
        if (item.status === 'pending' || item.status === 'skipped' || item.status === 'todo') {
          skippedNames.push(`${suiteLabel} :: ${title} (${item.status})`);
        } else if (item.status === 'failed') {
          failedNames.push(`${suiteLabel} :: ${title}`);
        }
      }
    }
  }

  if (report.success !== true) {
    errors.push('Vitest 报告标记 success !== true');
  }
  if (numFailedTests > 0 || numFailedTestSuites > 0 || failedNames.length > 0) {
    const detail = failedNames.length > 0 ? `：${failedNames.join(', ')}` : '';
    errors.push(`存在失败的前端测试（用例 ${numFailedTests}，套件 ${numFailedTestSuites}）${detail}`);
  }
  if (numPendingTests > 0 || numTodoTests > 0 || skippedNames.length > 0) {
    const detail = skippedNames.length > 0 ? `：${skippedNames.join(', ')}` : '';
    errors.push(`检测到被跳过或 todo 的前端测试（pending=${numPendingTests}, todo=${numTodoTests}）${detail}`);
  }
  if (numPassedTests <= 0) {
    errors.push('前端 Vitest 实跑通过用例数为 0，请核对测试匹配规则');
  } else if (numPassedTests < baseline.minPassed) {
    errors.push(`前端 Vitest 通过用例数低于基线：实测 ${numPassedTests} < 基线 ${baseline.minPassed}`);
  }

  return {
    ok: errors.length === 0,
    errors,
    stats: {
      passed: numPassedTests,
      failed: numFailedTests,
      pending: numPendingTests,
      todo: numTodoTests,
      total: numTotalTests,
      suites: numTotalTestSuites,
    },
    skippedNames,
    failedNames,
  };
}

/** 渲染终端与 GitHub Actions Step Summary 共用的 Markdown 汇总表。 */
function formatSummaryMarkdown(result, baseline) {
  const { passed, failed, pending, todo, suites } = result.stats;
  const lines = [
    '### 前端 Vitest 测试防静默跳过守卫',
    '',
    '| 套件数 | 实测通过 | 基线下限 | 失败 | 跳过 (pending/todo) | 状态 |',
    '| ---: | ---: | ---: | ---: | ---: | --- |',
    `| ${suites} | ${passed} | >= ${baseline.minPassed} | ${failed} | ${pending}/${todo} | ${result.ok ? 'PASS' : 'FAIL'} |`,
  ];
  if (!result.ok) {
    lines.push('', '失败原因：');
    for (const err of result.errors) {
      lines.push(`- ${err}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

/** 若处于 GitHub Actions 环境，将汇总表追加写入 Step Summary。 */
function appendGitHubStepSummary(markdown) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) return;
  fs.appendFileSync(summaryPath, `\n${markdown}`, 'utf8');
}

/** 执行纯内存边界自检，验证正向通过、skip/todo 拦截、.only 退出码失败与基线下限检查。 */
function runSelfTest() {
  const baseline = parseWebGuardBaseline({
    go: { minTotalTopLevelPassed: 1, packages: { 'cmd/babylog': 1 } },
    web: { minPassed: 3 },
  });

  // 1. 正向场景：全量通过且达标。
  const passRes = evaluateWebTestReport(
    {
      success: true,
      numTotalTestSuites: 2,
      numFailedTestSuites: 0,
      numTotalTests: 3,
      numPassedTests: 3,
      numFailedTests: 0,
      numPendingTests: 0,
      numTodoTests: 0,
      testResults: [
        {
          name: 'tests/lib/time.test.ts',
          assertionResults: [
            { fullName: 'a', status: 'passed' },
            { fullName: 'b', status: 'passed' },
            { fullName: 'c', status: 'passed' },
          ],
        },
      ],
    },
    baseline,
    0,
  );
  assert.equal(passRes.ok, true, `正向场景应通过：${passRes.errors.join('; ')}`);

  // 2. 负向场景：存在 it.skip / describe.skip（pending）。
  const skipRes = evaluateWebTestReport(
    {
      success: true,
      numTotalTestSuites: 2,
      numFailedTestSuites: 0,
      numTotalTests: 4,
      numPassedTests: 3,
      numFailedTests: 0,
      numPendingTests: 1,
      numTodoTests: 0,
      testResults: [
        {
          name: 'tests/lib/time.test.ts',
          assertionResults: [{ fullName: 'skipped case', status: 'pending' }],
        },
      ],
    },
    baseline,
    0,
  );
  assert.equal(skipRes.ok, false, '存在 pending 跳过用例必须失败');
  assert.ok(skipRes.errors.some((e) => e.includes('skipped case')));

  // 3. 负向场景：存在 it.todo。
  const todoRes = evaluateWebTestReport(
    {
      success: true,
      numTotalTestSuites: 1,
      numFailedTestSuites: 0,
      numTotalTests: 4,
      numPassedTests: 3,
      numFailedTests: 0,
      numPendingTests: 0,
      numTodoTests: 1,
      testResults: [
        {
          name: 'tests/lib/ics.test.ts',
          assertionResults: [{ fullName: 'todo case', status: 'todo' }],
        },
      ],
    },
    baseline,
    0,
  );
  assert.equal(todoRes.ok, false, '存在 todo 用例必须失败');
  assert.ok(todoRes.errors.some((e) => e.includes('todo case')));

  // 4. 负向场景：通过数低于基线或为 0。
  const lowRes = evaluateWebTestReport(
    {
      success: true,
      numTotalTestSuites: 1,
      numFailedTestSuites: 0,
      numTotalTests: 2,
      numPassedTests: 2,
      numFailedTests: 0,
      numPendingTests: 0,
      numTodoTests: 0,
      testResults: [],
    },
    baseline,
    0,
  );
  assert.equal(lowRes.ok, false, '通过数低于基线必须失败');
  assert.ok(lowRes.errors.some((e) => e.includes('低于基线')));

  // 5. 负向场景：--allowOnly=false 拦下 .only 导致非零退出。
  const onlyRes = evaluateWebTestReport(null, baseline, 1);
  assert.equal(onlyRes.ok, false, '非零退出或缺失报告必须失败');
  assert.ok(onlyRes.errors.some((e) => e.includes('.only')));

  // 6. 真实仓库基线文件校验。
  const repoBaseline = parseWebGuardBaseline(JSON.parse(fs.readFileSync(DEFAULT_BASELINE_PATH, 'utf8')));
  assert.ok(repoBaseline.minPassed > 0);

  console.log('check-web-test-guard --self-test passed');
}

/** 解析命令行参数并拒绝未知选项。 */
function parseArgs(argv) {
  let selfTest = false;
  for (const arg of argv) {
    if (arg === '--self-test') {
      selfTest = true;
    } else {
      console.error(`未知参数：${arg}（仅支持 --self-test）`);
      process.exit(1);
    }
  }
  return { selfTest };
}

function main() {
  const { selfTest } = parseArgs(process.argv.slice(2));
  if (selfTest) {
    runSelfTest();
    return;
  }

  const baseline = parseWebGuardBaseline(JSON.parse(fs.readFileSync(DEFAULT_BASELINE_PATH, 'utf8')));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'babylog-web-guard-'));
  const reportFile = path.join(tmpDir, 'vitest-report.json');

  try {
    const proc = spawnSync(
      'pnpm',
      ['exec', 'vitest', 'run', '--allowOnly=false', '--reporter=json', `--outputFile=${reportFile}`],
      {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024,
      },
    );

    if (proc.error) {
      console.error(`执行 vitest 失败：${proc.error.message}`);
      process.exit(1);
    }

    let report = null;
    if (fs.existsSync(reportFile)) {
      try {
        report = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
      } catch {
        report = null;
      }
    }

    const result = evaluateWebTestReport(report, baseline, proc.status ?? 1);
    const summaryMd = formatSummaryMarkdown(result, baseline);
    process.stdout.write(summaryMd);
    appendGitHubStepSummary(summaryMd);

    if (!result.ok) {
      if (proc.stdout?.trim()) {
        console.error('\n--- vitest stdout ---');
        console.error(proc.stdout.trimEnd());
      }
      if (proc.stderr?.trim()) {
        console.error('\n--- vitest stderr ---');
        console.error(proc.stderr.trimEnd());
      }
      process.exit(1);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

const isDirectExecution = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectExecution) {
  main();
}
