#!/usr/bin/env node
/**
 * BabyLog Go 后端覆盖率棘轮硬门禁：
 * 1. 执行 `CGO_ENABLED=0 go test -count=1 -coverpkg=./internal/... -coverprofile=<tmp> ./internal/...` 采集跨包真实合并覆盖率；
 * 2. 按代码块键（file:start,end）跨测试包去重合并执行计数，排除无生产语句包与条件编译静态嵌入包；
 * 3. 对比 `scripts/go-coverage-baseline.json` 的全仓总基线与全量生产包下限（只升不降），并拦截新增未登记生产包漏网；
 * 4. 打印终端明细并按需追加 Markdown 汇总表到 `$GITHUB_STEP_SUMMARY`，支持 `--self-test` 纯内存自检。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
const DEFAULT_BASELINE_PATH = path.join(REPO_ROOT, 'scripts', 'go-coverage-baseline.json');
const DEFAULT_GO_MOD_PATH = path.join(REPO_ROOT, 'backend', 'go.mod');
const DEFAULT_MODULE_PATH = 'github.com/nt1r/babylog/backend';

/** 判断值是否为普通 JSON 对象（排除 null 与数组）。 */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 从 backend/go.mod 读取模块路径，用于将 coverprofile 绝对导入路径归一化为包相对路径。 */
function readModulePath(goModPath) {
  if (!fs.existsSync(goModPath)) {
    return DEFAULT_MODULE_PATH;
  }
  const content = fs.readFileSync(goModPath, 'utf8');
  const match = content.match(/^module\s+(\S+)/m);
  return match ? match[1] : DEFAULT_MODULE_PATH;
}

/** 校验百分比阈值合法性（0 < value <= 100 且最多两位小数，确保整数倍率比较精确）。 */
function assertValidThreshold(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 100) {
    throw new Error(`${label} 必须为 (0, 100] 范围内的有限数值`);
  }
  if (Math.abs(Math.round(value * 100) - value * 100) > 1e-9) {
    throw new Error(`${label} 最多支持两位小数（实际：${value}）`);
  }
}

/** 校验并解析 Go 覆盖率基线配置。 */
export function parseCoverageBaseline(raw) {
  if (!isPlainObject(raw)) {
    throw new Error('覆盖率基线顶层必须为 JSON 对象');
  }
  assertValidThreshold(raw.total, 'total');

  if (!Array.isArray(raw.exclude)) {
    throw new Error('exclude 必须为字符串数组');
  }
  /** @type {Set<string>} */
  const excludeSet = new Set();
  for (const item of raw.exclude) {
    if (typeof item !== 'string' || !item || item.trim() !== item) {
      throw new Error(`exclude 包含非法包名：${JSON.stringify(item)}`);
    }
    if (excludeSet.has(item)) {
      throw new Error(`exclude 包含重复包名：${item}`);
    }
    excludeSet.add(item);
  }

  if (!isPlainObject(raw.packages) || Object.keys(raw.packages).length === 0) {
    throw new Error('packages 必须为非空对象');
  }
  /** @type {Record<string, number>} */
  const packages = {};
  for (const [pkg, threshold] of Object.entries(raw.packages)) {
    if (!pkg || pkg.trim() !== pkg) {
      throw new Error(`packages 包含非法包名：${JSON.stringify(pkg)}`);
    }
    if (excludeSet.has(pkg)) {
      throw new Error(`包 ${pkg} 不能同时出现在 packages 与 exclude 中`);
    }
    assertValidThreshold(threshold, `packages["${pkg}"]`);
    packages[pkg] = threshold;
  }

  return {
    exclude: [...excludeSet],
    excludeSet,
    total: raw.total,
    packages,
  };
}

/**
 * 解析 Go coverprofile 文本并跨测试包按代码块（file:start,end）去重合并计数。
 * 使用 `-coverpkg=./internal/...` 时每个被测包都会写入一遍全部被测包代码块，必须合并后再统计覆盖率。
 */
export function parseCoverProfile(profileContent, modulePath = DEFAULT_MODULE_PATH) {
  const lines = profileContent.split(/\r?\n/);
  let sawModeHeader = false;
  /** @type {Map<string, { pkg: string, stmts: number, count: number }>} */
  const blocks = new Map();

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('mode:')) {
      sawModeHeader = true;
      continue;
    }

    const parts = line.split(/\s+/);
    if (parts.length !== 3) {
      throw new Error(`无法解析 coverprofile 行：${line}`);
    }
    const [loc, stmtsRaw, countRaw] = parts;
    const colonIdx = loc.lastIndexOf(':');
    if (colonIdx <= 0) {
      throw new Error(`coverprofile 缺少有效文件定位：${line}`);
    }
    const stmts = Number(stmtsRaw);
    const count = Number(countRaw);
    if (!Number.isInteger(stmts) || stmts < 0 || !Number.isInteger(count) || count < 0) {
      throw new Error(`coverprofile 语句数或命中计数非法：${line}`);
    }

    const filePath = loc.slice(0, colonIdx);
    const prefix = `${modulePath}/`;
    const relFile = filePath.startsWith(prefix) ? filePath.slice(prefix.length) : filePath;
    const slashIdx = relFile.lastIndexOf('/');
    const pkg = slashIdx > 0 ? relFile.slice(0, slashIdx) : '.';

    const existing = blocks.get(loc);
    if (!existing) {
      blocks.set(loc, { pkg, stmts, count });
    } else {
      if (existing.stmts !== stmts) {
        throw new Error(`同一代码块语句数不一致（${loc}）：${existing.stmts} vs ${stmts}`);
      }
      existing.count += count;
    }
  }

  if (!sawModeHeader) {
    throw new Error('coverprofile 缺少 mode: 头行');
  }

  /** @type {Map<string, { covered: number, total: number }>} */
  const byPackage = new Map();
  for (const block of blocks.values()) {
    const stats = byPackage.get(block.pkg) || { covered: 0, total: 0 };
    stats.total += block.stmts;
    if (block.count > 0) {
      stats.covered += block.stmts;
    }
    byPackage.set(block.pkg, stats);
  }

  return byPackage;
}

/** 使用精确整数倍率校验覆盖率是否达标，规避 IEEE 754 浮点误差（如 29/100*100）。 */
function meetsThreshold(covered, total, minPercent) {
  if (total <= 0) return false;
  const scaledMin = Math.round(minPercent * 100);
  return covered * 10000 >= scaledMin * total;
}

/** 计算百分比数值用于展示（两位小数口径）。 */
function calcPercent(covered, total) {
  if (total <= 0) return 0;
  return (covered * 100) / total;
}

/** 格式化基线阈值（保留 1 位小数，若含百分位则保留 2 位小数，避免显示与实际判定值因四舍五入产生偏差）。 */
function formatThreshold(minPct) {
  return Math.round(minPct * 100) % 10 === 0 ? minPct.toFixed(1) : minPct.toFixed(2);
}

/** 结合合并后的分包语句统计与基线配置执行全包与总覆盖率棘轮校验。 */
export function evaluateCoverage(byPackage, baseline) {
  /** @type {string[]} */
  const errors = [];
  /** @type {Array<{ pkg: string, covered: number, total: number, pct: number, minPct: number | null, delta: number | null, status: string }>} */
  const rows = [];

  let grandCovered = 0;
  let grandTotal = 0;

  const measuredNonExcluded = [...byPackage.entries()]
    .filter(([pkg]) => !baseline.excludeSet.has(pkg))
    .sort((a, b) => a[0].localeCompare(b[0]));

  const seenPackages = new Set();

  for (const [pkg, stats] of measuredNonExcluded) {
    seenPackages.add(pkg);
    grandCovered += stats.covered;
    grandTotal += stats.total;
    const pct = calcPercent(stats.covered, stats.total);

    if (!Object.hasOwn(baseline.packages, pkg)) {
      errors.push(
        `发现未登记的生产包 ${pkg}（实测 ${pct.toFixed(2)}%），请在 scripts/go-coverage-baseline.json 的 packages 或 exclude 中显式声明`,
      );
      rows.push({
        pkg,
        covered: stats.covered,
        total: stats.total,
        pct,
        minPct: null,
        delta: null,
        status: 'UNREGISTERED',
      });
      continue;
    }

    const minPct = baseline.packages[pkg];
    const ok = meetsThreshold(stats.covered, stats.total, minPct);
    const delta = pct - minPct;
    if (!ok) {
      errors.push(
        `包 ${pkg} 覆盖率低于棘轮下限：实测 ${pct.toFixed(2)}% (${stats.covered}/${stats.total}) < 基线 ${formatThreshold(minPct)}%（差值 ${delta.toFixed(2)}%）`,
      );
    }
    rows.push({
      pkg,
      covered: stats.covered,
      total: stats.total,
      pct,
      minPct,
      delta,
      status: ok ? 'PASS' : 'FAIL',
    });
  }

  for (const [pkg, minPct] of Object.entries(baseline.packages).sort((a, b) => a[0].localeCompare(b[0]))) {
    if (!seenPackages.has(pkg)) {
      errors.push(`基线中声明的包 ${pkg} 未出现在本次覆盖率统计中（可能被移动、删除或无有效语句）`);
      rows.push({
        pkg,
        covered: 0,
        total: 0,
        pct: 0,
        minPct,
        delta: -minPct,
        status: 'MISSING',
      });
    }
  }

  const totalPct = calcPercent(grandCovered, grandTotal);
  const totalOk = meetsThreshold(grandCovered, grandTotal, baseline.total);
  const totalDelta = totalPct - baseline.total;
  if (grandTotal <= 0) {
    errors.push('未能采集到任何非排除生产包的语句覆盖数据');
  } else if (!totalOk) {
    errors.push(
      `全仓合并覆盖率低于棘轮总基线：实测 ${totalPct.toFixed(2)}% (${grandCovered}/${grandTotal}) < 基线 ${formatThreshold(baseline.total)}%（差值 ${totalDelta.toFixed(2)}%）`,
    );
  }

  return {
    ok: errors.length === 0,
    errors,
    rows,
    total: {
      covered: grandCovered,
      total: grandTotal,
      pct: totalPct,
      minPct: baseline.total,
      delta: totalDelta,
      ok: totalOk,
    },
  };
}

/** 格式化差值字符串（带 +/- 符号）。 */
function formatDelta(delta) {
  if (delta === null) return '—';
  const sign = delta >= 0 ? '+' : '';
  return `${sign}${delta.toFixed(2)}%`;
}

/** 渲染终端与 GitHub Actions Step Summary 共用的 Markdown 覆盖率汇总表。 */
function formatSummaryMarkdown(result, baseline) {
  const lines = [
    '### Go 跨包合并覆盖率棘轮',
    '',
    '| 包路径 | 语句覆盖 | 实测覆盖率 | 基线下限 | 差值 | 状态 |',
    '| --- | ---: | ---: | ---: | ---: | --- |',
  ];

  for (const row of result.rows) {
    const minStr = row.minPct === null ? '未登记' : `${formatThreshold(row.minPct)}%`;
    lines.push(
      `| \`${row.pkg}\` | ${row.covered}/${row.total} | ${row.pct.toFixed(2)}% | ${minStr} | ${formatDelta(row.delta)} | ${row.status} |`,
    );
  }

  lines.push(
    `| **总计（排除非生产/条件编译包）** | **${result.total.covered}/${result.total.total}** | **${result.total.pct.toFixed(2)}%** | **${formatThreshold(result.total.minPct)}%** | **${formatDelta(result.total.delta)}** | **${result.total.ok && result.ok ? 'PASS' : 'FAIL'}** |`,
  );

  lines.push('', `> 排除包：${baseline.exclude.map((pkg) => `\`${pkg}\``).join('、')}`);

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

/**
 * 扫描 backend/internal 下包含非测试 Go 源码的包目录（返回类似 `internal/dailylog` 的相对路径）。
 * @param {string} backendInternalDir
 */
export function discoverInternalGoPackages(backendInternalDir) {
  /** @type {string[]} */
  const packages = [];
  const walk = (dir, relPrefix) => {
    if (!fs.existsSync(dir)) return;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const hasProdGo = entries.some((e) => e.isFile() && e.name.endsWith('.go') && !e.name.endsWith('_test.go'));
    if (hasProdGo && relPrefix) {
      packages.push(relPrefix);
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const nextRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      walk(path.join(dir, entry.name), nextRel);
    }
  };
  walk(backendInternalDir, 'internal');
  return packages.sort();
}

/**
 * 零测试开销核对 backend/internal 生产包目录与覆盖率基线登记表是否完全同步（防漏登记新包或残留已删包）。
 * @param {string[]} discoveredPackages
 * @param {ReturnType<typeof parseCoverageBaseline>} baseline
 */
export function checkPackageRegistry(discoveredPackages, baseline) {
  /** @type {string[]} */
  const errors = [];
  const discoveredSet = new Set(discoveredPackages);

  for (const pkg of discoveredPackages) {
    if (baseline.excludeSet.has(pkg)) continue;
    if (!Object.hasOwn(baseline.packages, pkg)) {
      errors.push(
        `发现未登记覆盖率基线的新增生产包 ${pkg}（请在 scripts/go-coverage-baseline.json 的 packages 或 exclude 中登记）`,
      );
    }
  }
  for (const pkg of Object.keys(baseline.packages)) {
    if (!discoveredSet.has(pkg)) {
      errors.push(`基线中声明的生产包 ${pkg} 在 backend/internal 下不存在（请清理或核对目录名）`);
    }
  }
  return { ok: errors.length === 0, errors };
}

/** 执行纯内存边界自检，覆盖跨包块合并、精确分数比较、排除包、新增未登记包与缺失包场景。 */
function runSelfTest() {
  const baseline = parseCoverageBaseline({
    exclude: ['internal/integration', 'internal/webui'],
    total: 80.0,
    packages: {
      'internal/auth': 75.0,
      'internal/config': 90.6,
    },
  });

  // 1. 正向场景：同一代码块被两个测试包各输出一次（一次 0、一次 2），合并后应计为已覆盖；
  //    同时验证 39/43 (90.6976%) >= 90.6%，且排除包不影响总分母。
  const mergedProfile = [
    'mode: set',
    `${DEFAULT_MODULE_PATH}/internal/auth/store.go:10.1,15.2 3 0`,
    `${DEFAULT_MODULE_PATH}/internal/auth/store.go:10.1,15.2 3 2`,
    `${DEFAULT_MODULE_PATH}/internal/auth/store.go:20.1,22.2 1 0`,
    `${DEFAULT_MODULE_PATH}/internal/config/config.go:10.1,30.2 39 1`,
    `${DEFAULT_MODULE_PATH}/internal/config/config.go:31.1,35.2 4 0`,
    `${DEFAULT_MODULE_PATH}/internal/webui/stub.go:10.1,12.2 10 0`,
  ].join('\n');

  const parsed = parseCoverProfile(mergedProfile);
  const passRes = evaluateCoverage(parsed, baseline);
  assert.equal(passRes.ok, true, `正向合并场景应通过：${passRes.errors.join('; ')}`);
  assert.equal(passRes.total.covered, 42);
  assert.equal(passRes.total.total, 47);

  // 2. 精度边界：39/43 (90.6976%) 面对 90.7% 下限必须判失败（不被四舍五入蒙混）。
  const strictBaseline = parseCoverageBaseline({
    exclude: ['internal/webui'],
    total: 80.0,
    packages: {
      'internal/auth': 75.0,
      'internal/config': 90.7,
    },
  });
  const strictRes = evaluateCoverage(parsed, strictBaseline);
  assert.equal(strictRes.ok, false, '39/43 不足 90.7% 必须失败');
  assert.ok(strictRes.errors.some((e) => e.includes('internal/config')));

  // 3. 精确整除边界与阈值展示精度：验证 29/100 对比 29.0% 不受 IEEE 754 浮点精度误报。
  assert.equal(meetsThreshold(29, 100, 29.0), true);
  assert.equal(meetsThreshold(29, 100, 29.01), false);
  assert.equal(formatThreshold(86.6), '86.6');
  assert.equal(formatThreshold(82), '82.0');
  assert.equal(formatThreshold(77.25), '77.25');

  // 4. 负向场景：单包跌破下限（即使总覆盖率仍高于总基线）必须失败。
  const dropAuthProfile = [
    'mode: set',
    `${DEFAULT_MODULE_PATH}/internal/auth/store.go:10.1,15.2 2 1`,
    `${DEFAULT_MODULE_PATH}/internal/auth/store.go:20.1,22.2 2 0`,
    `${DEFAULT_MODULE_PATH}/internal/config/config.go:10.1,30.2 43 1`,
  ].join('\n');
  const dropAuthRes = evaluateCoverage(parseCoverProfile(dropAuthProfile), baseline);
  assert.equal(dropAuthRes.ok, false, '单包跌破下限必须失败');
  assert.ok(dropAuthRes.errors.some((e) => e.includes('internal/auth')));

  // 5. 负向场景：新增生产包未登记在 packages 或 exclude 中必须失败（全包治理防盲区）。
  const extraPkgProfile = [mergedProfile, `${DEFAULT_MODULE_PATH}/internal/notify/service.go:10.1,20.2 5 5`].join('\n');
  const extraPkgRes = evaluateCoverage(parseCoverProfile(extraPkgProfile), baseline);
  assert.equal(extraPkgRes.ok, false, '未登记新包必须失败');
  assert.ok(extraPkgRes.errors.some((e) => e.includes('internal/notify')));

  // 6. 负向场景：基线中声明的包消失必须失败。
  const missingPkgProfile = ['mode: set', `${DEFAULT_MODULE_PATH}/internal/config/config.go:10.1,30.2 43 1`].join('\n');
  const missingPkgRes = evaluateCoverage(parseCoverProfile(missingPkgProfile), baseline);
  assert.equal(missingPkgRes.ok, false, '基线声明包缺失必须失败');
  assert.ok(missingPkgRes.errors.some((e) => e.includes('internal/auth')));

  // 7. 负向场景：基线 packages 与 exclude 重叠必须报错。
  assert.throws(() =>
    parseCoverageBaseline({
      exclude: ['internal/webui'],
      total: 80.0,
      packages: { 'internal/webui': 50.0 },
    }),
  );

  // 8. 零测试开销包登记表自检（覆盖全同步、未登记新包、残留旧包与排除包放行）。
  const regOk = checkPackageRegistry(['internal/auth', 'internal/config', 'internal/webui'], baseline);
  assert.equal(regOk.ok, true, `已登记与排除包组合应通过：${regOk.errors.join('; ')}`);
  const regExtra = checkPackageRegistry(['internal/auth', 'internal/config', 'internal/notify'], baseline);
  assert.equal(regExtra.ok, false, '目录中新增未登记包必须被拦截');
  assert.ok(regExtra.errors.some((e) => e.includes('internal/notify')));
  const regMissing = checkPackageRegistry(['internal/config'], baseline);
  assert.equal(regMissing.ok, false, '基线中残留不存在包必须被拦截');
  assert.ok(regMissing.errors.some((e) => e.includes('internal/auth')));

  // 9. 真实仓库基线文件结构自检。
  const repoBaseline = parseCoverageBaseline(JSON.parse(fs.readFileSync(DEFAULT_BASELINE_PATH, 'utf8')));
  assert.ok(Object.keys(repoBaseline.packages).length >= 10);

  console.log('check-go-coverage --self-test passed');
}

/** 解析命令行参数并拒绝未知选项。 */
function parseArgs(argv) {
  let selfTest = false;
  let checkRegistry = false;
  for (const arg of argv) {
    if (arg === '--self-test') {
      selfTest = true;
    } else if (arg === '--check-registry') {
      checkRegistry = true;
    } else {
      console.error(`未知参数：${arg}（仅支持 --self-test 或 --check-registry）`);
      process.exit(1);
    }
  }
  return { selfTest, checkRegistry };
}

function main() {
  const { selfTest, checkRegistry } = parseArgs(process.argv.slice(2));
  if (selfTest) {
    runSelfTest();
    return;
  }

  const baseline = parseCoverageBaseline(JSON.parse(fs.readFileSync(DEFAULT_BASELINE_PATH, 'utf8')));
  if (checkRegistry) {
    const discovered = discoverInternalGoPackages(path.join(REPO_ROOT, 'backend', 'internal'));
    const reg = checkPackageRegistry(discovered, baseline);
    if (!reg.ok) {
      console.error(`Go 覆盖率基线包登记核对失败：\n  ${reg.errors.join('\n  ')}`);
      process.exit(1);
    }
    console.log(`check-go-coverage --check-registry passed (${Object.keys(baseline.packages).length} packages)`);
    return;
  }
  const modulePath = readModulePath(DEFAULT_GO_MOD_PATH);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'babylog-go-cov-'));
  const coverProfilePath = path.join(tmpDir, 'coverage.out');

  try {
    const proc = spawnSync(
      'go',
      ['test', '-count=1', '-coverpkg=./internal/...', `-coverprofile=${coverProfilePath}`, './internal/...'],
      {
        cwd: path.join(REPO_ROOT, 'backend'),
        env: { ...process.env, CGO_ENABLED: '0' },
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
      },
    );

    if (proc.error) {
      console.error(`执行 go test 覆盖率采集失败：${proc.error.message}`);
      process.exit(1);
    }
    if ((proc.status ?? 1) !== 0) {
      if (proc.stdout) process.stderr.write(proc.stdout);
      if (proc.stderr) process.stderr.write(proc.stderr);
      console.error(`go test 覆盖率采集退出码非零（exit=${proc.status ?? 1}）`);
      process.exit(1);
    }
    if (!fs.existsSync(coverProfilePath)) {
      console.error('未生成 coverage.out 覆盖率文件');
      process.exit(1);
    }

    const profileContent = fs.readFileSync(coverProfilePath, 'utf8');
    const byPackage = parseCoverProfile(profileContent, modulePath);
    const result = evaluateCoverage(byPackage, baseline);
    const summaryMd = formatSummaryMarkdown(result, baseline);

    process.stdout.write(summaryMd);
    appendGitHubStepSummary(summaryMd);

    if (!result.ok) {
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
