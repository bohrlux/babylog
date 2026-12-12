#!/usr/bin/env node
/**
 * BabyLog Go 后端测试防静默跳过守卫：
 * 1. 执行 `CGO_ENABLED=0 go test -count=1 -json ./...` 采集完整测试事件流；
 * 2. 仅统计顶层 `Test*` 函数通过数（显式忽略含 `/` 的 `t.Run` 子测试事件，防止表驱动子用例虚高掩盖顶层测试丢失）；
 * 3. 拦截任意层级（顶层或 `t.Run` 子测试）的 `Action == "skip"`、任意用例/包失败，以及顶层通过数低于单一事实来源基线；
 * 4. 支持 `--self-test` 运行纯内存解析与边界自检（零磁盘与子进程开销），遇到未知命令行选项立即非零退出。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
const DEFAULT_BASELINE_PATH = path.join(REPO_ROOT, 'scripts', 'test-guard-baseline.json');
const DEFAULT_GO_MOD_PATH = path.join(REPO_ROOT, 'backend', 'go.mod');
const DEFAULT_MODULE_PATH = 'github.com/nt1r/babylog/backend';

/** 判断值是否为普通 JSON 对象（排除 null 与数组）。 */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 从 backend/go.mod 解析 Go 模块路径，便于将事件流中的完整导入路径归一化为包相对路径。 */
function readModulePath(goModPath) {
  if (!fs.existsSync(goModPath)) {
    return DEFAULT_MODULE_PATH;
  }
  const content = fs.readFileSync(goModPath, 'utf8');
  const match = content.match(/^module\s+(\S+)/m);
  return match ? match[1] : DEFAULT_MODULE_PATH;
}

/** 将 Go 完整包路径归一化为相对 backend/ 的包名。 */
function normalizePackageName(pkgPath, modulePath) {
  if (!pkgPath) return '';
  if (pkgPath === modulePath) return '.';
  const prefix = `${modulePath}/`;
  return pkgPath.startsWith(prefix) ? pkgPath.slice(prefix.length) : pkgPath;
}

/** 校验并提取 Go 测试防静默跳过基线配置。 */
export function parseGoGuardBaseline(raw) {
  if (!isPlainObject(raw) || !isPlainObject(raw.go)) {
    throw new Error('基线文件缺少有效的 go 配置段');
  }
  const { minTotalTopLevelPassed, packages } = raw.go;
  if (!Number.isInteger(minTotalTopLevelPassed) || minTotalTopLevelPassed <= 0) {
    throw new Error('go.minTotalTopLevelPassed 必须为正整数');
  }
  if (!isPlainObject(packages) || Object.keys(packages).length === 0) {
    throw new Error('go.packages 必须为非空对象');
  }
  /** @type {Record<string, number>} */
  const normalizedPackages = {};
  for (const [pkg, minCount] of Object.entries(packages)) {
    if (!pkg || pkg.trim() !== pkg) {
      throw new Error(`go.packages 包含非法包名：${JSON.stringify(pkg)}`);
    }
    if (!Number.isInteger(minCount) || minCount <= 0) {
      throw new Error(`go.packages["${pkg}"] 必须为正整数`);
    }
    normalizedPackages[pkg] = minCount;
  }
  return {
    minTotalTopLevelPassed,
    packages: normalizedPackages,
  };
}

/** 解析 `go test -json` 标准输出事件流，按顶层通过、全层级跳过与失败归类。 */
export function parseGoTestJsonStream(jsonOutput, modulePath = DEFAULT_MODULE_PATH) {
  /** @type {Map<string, Set<string>>} */
  const topLevelPassedByPkg = new Map();
  /** @type {Array<{ pkg: string, test: string }>} */
  const skippedTests = [];
  /** @type {Array<{ pkg: string, test: string }>} */
  const failedTests = [];
  /** @type {Set<string>} */
  const failedPackages = new Set();
  /** @type {Map<string, string[]>} */
  const testOutputs = new Map();
  /** @type {Map<string, string[]>} */
  const packageOutputs = new Map();
  /** @type {string[]} */
  const nonJsonLines = [];

  for (const rawLine of jsonOutput.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      nonJsonLines.push(line);
      continue;
    }
    if (!isPlainObject(ev)) {
      nonJsonLines.push(line);
      continue;
    }

    const pkg = normalizePackageName(String(ev.Package || ev.ImportPath || ''), modulePath);
    const action = typeof ev.Action === 'string' ? ev.Action : '';
    const testName = typeof ev.Test === 'string' ? ev.Test : '';

    if (testName) {
      const key = `${pkg}::${testName}`;
      if (action === 'output' && typeof ev.Output === 'string') {
        const list = testOutputs.get(key) || [];
        list.push(ev.Output.trimEnd());
        testOutputs.set(key, list);
      } else if (action === 'pass') {
        // 仅统计不含 "/" 的顶层 Test* 函数，避免 t.Run 子测试计数虚高掩盖顶层测试丢失。
        if (!testName.includes('/')) {
          let set = topLevelPassedByPkg.get(pkg);
          if (!set) {
            set = new Set();
            topLevelPassedByPkg.set(pkg, set);
          }
          set.add(testName);
        }
      } else if (action === 'skip') {
        // 顶层与任意 t.Run 子测试跳过均记录并阻断，防止表驱动子用例内藏匿 t.Skip。
        skippedTests.push({ pkg, test: testName });
      } else if (action === 'fail') {
        failedTests.push({ pkg, test: testName });
      }
      continue;
    }

    // 无 Test 字段的包级事件：无测试文件的纯生产包会发包级 skip，属 Go 正常行为；
    // 缓存包级 output/build-output 便于编译失败或 TestMain 失败时完整呈现诊断信息。
    const pkgKey = pkg || '(unknown)';
    if ((action === 'output' || action === 'build-output') && typeof ev.Output === 'string') {
      const list = packageOutputs.get(pkgKey) || [];
      list.push(ev.Output.trimEnd());
      packageOutputs.set(pkgKey, list);
    } else if (action === 'fail' || action === 'build-fail') {
      failedPackages.add(pkgKey);
    }
  }

  /** @type {Record<string, number>} */
  const topLevelCounts = {};
  let totalTopLevelPassed = 0;
  for (const [pkg, set] of [...topLevelPassedByPkg.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    topLevelCounts[pkg] = set.size;
    totalTopLevelPassed += set.size;
  }

  return {
    topLevelCounts,
    totalTopLevelPassed,
    skippedTests,
    failedTests,
    failedPackages: [...failedPackages].sort(),
    testOutputs,
    packageOutputs,
    nonJsonLines,
  };
}

/** 结合 Go 进程退出码与基线配置评估测试守卫是否通过。 */
export function evaluateGoTestGuard(parsed, baseline, exitCode) {
  /** @type {string[]} */
  const errors = [];

  if (exitCode !== 0) {
    errors.push(`go test 退出码非零（exit=${exitCode}）`);
  }
  if (parsed.nonJsonLines.length > 0) {
    errors.push(`go test -json 输出包含 ${parsed.nonJsonLines.length} 行非 JSON 内容，首行：${parsed.nonJsonLines[0]}`);
  }
  if (parsed.failedPackages.length > 0) {
    errors.push(`存在失败的测试包：${parsed.failedPackages.join(', ')}`);
  }
  if (parsed.failedTests.length > 0) {
    const names = parsed.failedTests.map((item) => `${item.pkg}::${item.test}`);
    errors.push(`存在失败的测试用例（${names.length} 个）：${names.join(', ')}`);
  }
  if (parsed.skippedTests.length > 0) {
    const names = parsed.skippedTests.map((item) => `${item.pkg}::${item.test}`);
    errors.push(`检测到被跳过的 Go 测试（禁止 t.Skip，共 ${names.length} 个）：${names.join(', ')}`);
  }
  if (parsed.totalTopLevelPassed < baseline.minTotalTopLevelPassed) {
    errors.push(
      `全仓顶层 Test* 通过数低于基线：实测 ${parsed.totalTopLevelPassed} < 基线 ${baseline.minTotalTopLevelPassed}`,
    );
  }
  for (const [pkg, minCount] of Object.entries(baseline.packages)) {
    const actual = parsed.topLevelCounts[pkg] ?? 0;
    if (actual < minCount) {
      errors.push(`包 ${pkg} 顶层 Test* 通过数低于基线：实测 ${actual} < 基线 ${minCount}`);
    }
  }

  return {
    ok: errors.length === 0,
    errors,
  };
}

/** 渲染终端与 GitHub Actions Step Summary 共用的 Markdown 汇总表。 */
function formatSummaryMarkdown(parsed, baseline, result) {
  const lines = [
    '### Go 测试防静默跳过守卫',
    '',
    '| 范围 | 实测顶层通过 | 基线下限 | 跳过数 | 状态 |',
    '| --- | ---: | ---: | ---: | --- |',
  ];

  for (const [pkg, minCount] of Object.entries(baseline.packages)) {
    const actual = parsed.topLevelCounts[pkg] ?? 0;
    const pkgSkips = parsed.skippedTests.filter((item) => item.pkg === pkg).length;
    const pkgFails =
      parsed.failedTests.filter((item) => item.pkg === pkg).length + (parsed.failedPackages.includes(pkg) ? 1 : 0);
    const status = actual >= minCount && pkgSkips === 0 && pkgFails === 0 ? 'PASS' : 'FAIL';
    lines.push(`| \`${pkg}\` | ${actual} | >= ${minCount} | ${pkgSkips} | ${status} |`);
  }

  const totalStatus = result.ok ? 'PASS' : 'FAIL';
  lines.push(
    `| **全仓顶层总计** | **${parsed.totalTopLevelPassed}** | **>= ${baseline.minTotalTopLevelPassed}** | **${parsed.skippedTests.length}** | **${totalStatus}** |`,
  );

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

/** 执行纯内存边界自检，确保事件解析、子测试防虚高、子测试 t.Skip 拦截与基线校验不退化。 */
function runSelfTest() {
  const baseline = parseGoGuardBaseline({
    go: {
      minTotalTopLevelPassed: 4,
      packages: {
        'internal/integration': 2,
        'cmd/babylog': 1,
      },
    },
    web: {
      minPassed: 1,
    },
  });

  // 1. 正向场景：顶层通过数达标 + 大量 t.Run 子测试 + 无测试文件的包级 skip 正常放行。
  const passStream = [
    JSON.stringify({ Action: 'pass', Package: `${DEFAULT_MODULE_PATH}/internal/integration`, Test: 'TestA' }),
    JSON.stringify({ Action: 'pass', Package: `${DEFAULT_MODULE_PATH}/internal/integration`, Test: 'TestA/sub1' }),
    JSON.stringify({ Action: 'pass', Package: `${DEFAULT_MODULE_PATH}/internal/integration`, Test: 'TestB' }),
    JSON.stringify({ Action: 'pass', Package: `${DEFAULT_MODULE_PATH}/cmd/babylog`, Test: 'TestCLI' }),
    JSON.stringify({ Action: 'pass', Package: `${DEFAULT_MODULE_PATH}/internal/records`, Test: 'TestUnit' }),
    JSON.stringify({ Action: 'skip', Package: `${DEFAULT_MODULE_PATH}/internal/database/migrations` }),
    JSON.stringify({ Action: 'skip', Package: `${DEFAULT_MODULE_PATH}/internal/webui` }),
  ].join('\n');
  const passParsed = parseGoTestJsonStream(passStream);
  const passResult = evaluateGoTestGuard(passParsed, baseline, 0);
  assert.equal(passResult.ok, true, `正向场景应通过：${passResult.errors.join('; ')}`);
  assert.equal(passParsed.totalTopLevelPassed, 4);
  assert.equal(passParsed.topLevelCounts['internal/integration'], 2);

  // 2. 负向场景：t.Run 子测试不得充当顶层计数掩盖顶层用例丢失。
  const subtestInflatedStream = [
    JSON.stringify({ Action: 'pass', Package: `${DEFAULT_MODULE_PATH}/internal/integration`, Test: 'TestA' }),
    JSON.stringify({ Action: 'pass', Package: `${DEFAULT_MODULE_PATH}/internal/integration`, Test: 'TestA/case1' }),
    JSON.stringify({ Action: 'pass', Package: `${DEFAULT_MODULE_PATH}/internal/integration`, Test: 'TestA/case2' }),
    JSON.stringify({ Action: 'pass', Package: `${DEFAULT_MODULE_PATH}/cmd/babylog`, Test: 'TestCLI' }),
    JSON.stringify({ Action: 'pass', Package: `${DEFAULT_MODULE_PATH}/internal/records`, Test: 'TestUnit1' }),
    JSON.stringify({ Action: 'pass', Package: `${DEFAULT_MODULE_PATH}/internal/records`, Test: 'TestUnit2' }),
  ].join('\n');
  const inflatedResult = evaluateGoTestGuard(parseGoTestJsonStream(subtestInflatedStream), baseline, 0);
  assert.equal(inflatedResult.ok, false, '子测试不应计入顶层下限');
  assert.ok(inflatedResult.errors.some((e) => e.includes('internal/integration')));

  // 3. 负向场景：顶层 t.Skip 必须拦截。
  const topSkipStream = [
    passStream,
    JSON.stringify({ Action: 'skip', Package: `${DEFAULT_MODULE_PATH}/internal/integration`, Test: 'TestSkipped' }),
  ].join('\n');
  const topSkipResult = evaluateGoTestGuard(parseGoTestJsonStream(topSkipStream), baseline, 0);
  assert.equal(topSkipResult.ok, false, '顶层 t.Skip 必须失败');
  assert.ok(topSkipResult.errors.some((e) => e.includes('TestSkipped')));

  // 4. 负向场景：t.Run 子测试内嵌 t.Skip（即使外层顶层 Test* 报 pass）也必须拦截。
  const subSkipStream = [
    passStream,
    JSON.stringify({ Action: 'skip', Package: `${DEFAULT_MODULE_PATH}/internal/records`, Test: 'TestUnit/边界子用例' }),
  ].join('\n');
  const subSkipResult = evaluateGoTestGuard(parseGoTestJsonStream(subSkipStream), baseline, 0);
  assert.equal(subSkipResult.ok, false, 't.Run 子测试跳过必须失败');
  assert.ok(subSkipResult.errors.some((e) => e.includes('TestUnit/边界子用例')));

  // 5. 负向场景：全仓顶层总数回落（如单测被删）即使重点包达标也必须拦截。
  const lowTotalStream = [
    JSON.stringify({ Action: 'pass', Package: `${DEFAULT_MODULE_PATH}/internal/integration`, Test: 'TestA' }),
    JSON.stringify({ Action: 'pass', Package: `${DEFAULT_MODULE_PATH}/internal/integration`, Test: 'TestB' }),
    JSON.stringify({ Action: 'pass', Package: `${DEFAULT_MODULE_PATH}/cmd/babylog`, Test: 'TestCLI' }),
  ].join('\n');
  const lowTotalResult = evaluateGoTestGuard(parseGoTestJsonStream(lowTotalStream), baseline, 0);
  assert.equal(lowTotalResult.ok, false, '全仓顶层通过数低于基线必须失败');
  assert.ok(lowTotalResult.errors.some((e) => e.includes('全仓顶层')));

  // 6. 负向场景：包级编译/TestMain 失败须缓存诊断输出并拦截，单包有失败用例时汇总表状态不得显示 PASS。
  const buildFailStream = [
    passStream,
    JSON.stringify({
      Action: 'build-output',
      ImportPath: `${DEFAULT_MODULE_PATH}/internal/auth`,
      Output: 'internal/auth/store.go:10: undefined: badSym\n',
    }),
    JSON.stringify({ Action: 'build-fail', ImportPath: `${DEFAULT_MODULE_PATH}/internal/auth` }),
  ].join('\n');
  const buildFailParsed = parseGoTestJsonStream(buildFailStream);
  const buildFailResult = evaluateGoTestGuard(buildFailParsed, baseline, 1);
  assert.equal(buildFailResult.ok, false, '包级编译失败必须拦截');
  assert.ok(buildFailResult.errors.some((e) => e.includes('internal/auth')));
  assert.ok((buildFailParsed.packageOutputs.get('internal/auth') || []).some((l) => l.includes('undefined: badSym')));

  const pkgFailStream = [
    passStream,
    JSON.stringify({ Action: 'fail', Package: `${DEFAULT_MODULE_PATH}/internal/integration`, Test: 'TestBroken' }),
  ].join('\n');
  const pkgFailParsed = parseGoTestJsonStream(pkgFailStream);
  const pkgFailResult = evaluateGoTestGuard(pkgFailParsed, baseline, 1);
  const pkgFailMd = formatSummaryMarkdown(pkgFailParsed, baseline, pkgFailResult);
  assert.ok(pkgFailMd.includes('| `internal/integration` | 2 | >= 2 | 0 | FAIL |'));

  const badJsonResult = evaluateGoTestGuard(parseGoTestJsonStream(`${passStream}\nnot-json-line`), baseline, 0);
  assert.equal(badJsonResult.ok, false, '非 JSON 行污染输出必须拦截');

  // 7. 真实仓库基线文件结构自检，防止人工修改 JSON 时写错字段名或类型。
  const repoBaselineRaw = JSON.parse(fs.readFileSync(DEFAULT_BASELINE_PATH, 'utf8'));
  const repoBaseline = parseGoGuardBaseline(repoBaselineRaw);
  assert.ok(repoBaseline.packages['internal/integration'] > 0);
  assert.ok(repoBaseline.packages['cmd/babylog'] > 0);

  console.log('check-go-test-guard --self-test passed');
}

/** 解析命令行参数并拒绝未知选项，避免拼写错误静默回退默认行为。 */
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

  const baselineRaw = JSON.parse(fs.readFileSync(DEFAULT_BASELINE_PATH, 'utf8'));
  const baseline = parseGoGuardBaseline(baselineRaw);
  const modulePath = readModulePath(DEFAULT_GO_MOD_PATH);

  const proc = spawnSync('go', ['test', '-count=1', '-json', './...'], {
    cwd: path.join(REPO_ROOT, 'backend'),
    env: { ...process.env, CGO_ENABLED: '0' },
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });

  if (proc.error) {
    console.error(`执行 go test 失败：${proc.error.message}`);
    process.exit(1);
  }

  const parsed = parseGoTestJsonStream(proc.stdout || '', modulePath);
  const exitCode = proc.status ?? 1;
  const result = evaluateGoTestGuard(parsed, baseline, exitCode);
  const summaryMd = formatSummaryMarkdown(parsed, baseline, result);

  process.stdout.write(summaryMd);
  appendGitHubStepSummary(summaryMd);

  if (!result.ok) {
    if (proc.stderr?.trim()) {
      console.error('\n--- go test stderr ---');
      console.error(proc.stderr.trimEnd());
    }
    for (const pkg of parsed.failedPackages) {
      const logs = parsed.packageOutputs.get(pkg);
      if (logs && logs.length > 0) {
        console.error(`\n--- package ${pkg} ---`);
        console.error(logs.slice(-30).join('\n'));
      }
    }
    for (const item of [...parsed.failedTests, ...parsed.skippedTests]) {
      const logs = parsed.testOutputs.get(`${item.pkg}::${item.test}`);
      if (logs && logs.length > 0) {
        console.error(`\n--- ${item.pkg}::${item.test} ---`);
        console.error(logs.slice(-20).join('\n'));
      }
    }
    process.exit(1);
  }
}

const isDirectExecution = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectExecution) {
  main();
}
