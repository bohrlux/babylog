#!/usr/bin/env node
// BabyLog PR 测试配套提醒脚本（Advisory，仅写 GitHub Actions Step Summary，不评论、不阻塞合并）：
// 1. 全量分页拉取 PR 改动文件清单（解析 RFC 5988 Link rel="next" 响应头）；
// 2. 按端独立配对核查：
//    - 后端生产代码（backend/internal 与 backend/cmd 下的非测试 .go 文件）对应 backend 下的 *_test.go；
//    - 前端纯逻辑模块（src/lib、src/stores、src/components 下的 *-codec.ts 与 quick-record/codecs 下的 .ts，排除 .d.ts）对应 tests 下的 *.test.ts；
// 3. 当任一端改动生产代码但未改动该端任何测试文件时，仅向 $GITHUB_STEP_SUMMARY 输出清单与提醒，退出码恒为 0；
// 4. 支持 --self-test 运行纯内存分类、跨端配对与分页解析自检，遇到未知选项立即非零退出。

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_PAGES = 50;
const REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_API_BASE_URL = 'https://api.github.com';
const REPO_SLUG_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const BACKEND_PROD_RE = /^backend\/(?:internal|cmd)\/.*\.go$/;
const BACKEND_TEST_RE = /^backend\/.*_test\.go$/;
const FRONTEND_TEST_RE = /^tests\/.*\.test\.ts$/;
const FRONTEND_LOGIC_PATTERNS = [
  /^src\/lib\/.*\.ts$/,
  /^src\/stores\/.*\.ts$/,
  /^src\/components\/.*-codec\.ts$/,
  /^src\/components\/quick-record\/codecs\/.*\.ts$/,
];

/** 将路径统一为 POSIX `/` 分隔并去除前导 `./`。 */
function normalizePath(filePath) {
  return String(filePath || '')
    .replaceAll('\\', '/')
    .replace(/^\.\//, '');
}

/** 判断文件是否为后端 Go 生产代码（排除 *_test.go）。 */
export function isBackendProdFile(filePath) {
  const p = normalizePath(filePath);
  return BACKEND_PROD_RE.test(p) && !BACKEND_TEST_RE.test(p);
}

/** 判断文件是否为后端 Go 测试代码。 */
export function isBackendTestFile(filePath) {
  return BACKEND_TEST_RE.test(normalizePath(filePath));
}

/** 判断文件是否为前端 L1 纯 TS 逻辑模块（排除 .d.ts 类型声明与 .tsx 视图组件）。 */
export function isFrontendLogicFile(filePath) {
  const p = normalizePath(filePath);
  if (p.endsWith('.d.ts')) return false;
  return FRONTEND_LOGIC_PATTERNS.some((re) => re.test(p));
}

/** 判断文件是否为前端 L1 Vitest 单测文件。 */
export function isFrontendTestFile(filePath) {
  return FRONTEND_TEST_RE.test(normalizePath(filePath));
}

/** 按端独立配对评估 PR 改动文件清单，返回需提醒的前后端明细。 */
export function evaluatePrTestAdvisory(changedFiles) {
  const normalized = [...new Set(changedFiles.map(normalizePath).filter(Boolean))].sort();

  const backendProd = normalized.filter(isBackendProdFile);
  const backendTests = normalized.filter(isBackendTestFile);
  const frontendLogic = normalized.filter(isFrontendLogicFile);
  const frontendTests = normalized.filter(isFrontendTestFile);

  const backendMissingTests = backendProd.length > 0 && backendTests.length === 0;
  const frontendMissingTests = frontendLogic.length > 0 && frontendTests.length === 0;

  return {
    totalFiles: normalized.length,
    backendProd,
    backendTests,
    frontendLogic,
    frontendTests,
    backendMissingTests,
    frontendMissingTests,
    hasAdvisory: backendMissingTests || frontendMissingTests,
  };
}

/** 从 GitHub REST API 响应头 `Link` 中提取 `rel="next"` 的下一页 URL，并校验同源防令牌跨源泄露。 */
export function parseNextLink(linkHeader, expectedOrigin = null) {
  if (!linkHeader || typeof linkHeader !== 'string') return null;
  for (const part of linkHeader.split(',')) {
    const match = part.match(/<([^>]+)>\s*;\s*rel=["']?next["']?/i);
    if (match) {
      const nextUrl = match[1];
      if (expectedOrigin) {
        let parsed;
        try {
          parsed = new URL(nextUrl);
        } catch {
          throw new Error(`Link 响应头包含非法分页 URL：${nextUrl}`);
        }
        if (parsed.origin !== expectedOrigin) {
          throw new Error(`拒绝跟随跨源分页链接（预期 ${expectedOrigin}，实际 ${parsed.origin}）`);
        }
      }
      return nextUrl;
    }
  }
  return null;
}

/** 渲染写入 `$GITHUB_STEP_SUMMARY` 的 Markdown 提醒正文。 */
export function formatAdvisoryMarkdown(result) {
  const lines = ['### PR 测试配套提醒（Advisory，不阻塞合并）', ''];

  if (!result.hasAdvisory) {
    if (result.backendProd.length === 0 && result.frontendLogic.length === 0) {
      lines.push(
        `本次 PR（共 ${result.totalFiles} 个文件）未涉及后端 Go 生产代码或前端纯逻辑模块，无需补充对应自动化测试。`,
      );
    } else {
      lines.push(
        `本次 PR 已同步包含对应测试改动（后端测试 ${result.backendTests.length} 个，前端测试 ${result.frontendTests.length} 个）。`,
      );
    }
    return `${lines.join('\n')}\n`;
  }

  lines.push(
    '> 以下模块改动了生产逻辑但本次 PR 未同步改动对应测试文件。若属纯重构、注释调整或既有测试已充分覆盖，可忽略本提示；否则请参考 `docs/testing-guide.md` 补齐测试。',
    '',
  );

  if (result.backendMissingTests) {
    lines.push(
      `#### 后端 Go 生产代码已改动，未检测到 \`backend/**/*_test.go\` 变更（${result.backendProd.length} 个文件）`,
      '',
    );
    for (const f of result.backendProd) {
      lines.push(`- \`${f}\``);
    }
    lines.push('');
  }

  if (result.frontendMissingTests) {
    lines.push(
      `#### 前端纯 TS 逻辑模块已改动，未检测到 \`tests/**/*.test.ts\` 变更（${result.frontendLogic.length} 个文件）`,
      '',
    );
    for (const f of result.frontendLogic) {
      lines.push(`- \`${f}\``);
    }
    lines.push('');
  }

  return `${lines.join('\n')}`;
}

/** 分页拉取 PR 全量改动文件名清单（带请求超时与分页同源校验）。 */
async function fetchAllPrFiles(repo, prNumber, token, apiBaseUrl = DEFAULT_API_BASE_URL) {
  if (!REPO_SLUG_RE.test(repo)) {
    throw new Error(`非法仓库标识：${repo}`);
  }
  const normalizedBase = apiBaseUrl.replace(/\/+$/, '');
  const expectedOrigin = new URL(normalizedBase).origin;
  const files = [];
  let nextUrl = `${normalizedBase}/repos/${repo}/pulls/${prNumber}/files?per_page=100`;
  let pageCount = 0;

  while (nextUrl) {
    pageCount += 1;
    if (pageCount > MAX_PAGES) {
      throw new Error(`PR 文件分页超过上限（${MAX_PAGES} 页）`);
    }

    const headers = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'babylog-ci-test-advisory',
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const resp = await fetch(nextUrl, {
      headers,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!resp.ok) {
      throw new Error(`GitHub API 请求失败（HTTP ${resp.status}）：${nextUrl}`);
    }
    const items = await resp.json();
    if (!Array.isArray(items)) {
      throw new Error('GitHub API 返回的非预期非数组响应');
    }
    for (const item of items) {
      if (item && typeof item.filename === 'string') {
        files.push(item.filename);
      }
    }
    nextUrl = parseNextLink(resp.headers.get('link'), expectedOrigin);
  }

  return files;
}

/** 若处于 GitHub Actions 环境，将提醒正文追加写入 Step Summary。 */
function appendGitHubStepSummary(markdown) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) return;
  fs.appendFileSync(summaryPath, `\n${markdown}`, 'utf8');
}

/** 运行纯内存边界自检，覆盖全部路径模式、排除规则、跨端独立配对与分页 Link 解析。 */
function runSelfTest() {
  // 1. 路径分类边界校验。
  assert.equal(isBackendProdFile('backend/internal/records/store.go'), true);
  assert.equal(isBackendProdFile('backend/cmd/babylog/serve.go'), true);
  assert.equal(isBackendProdFile('backend/internal/records/store_test.go'), false);
  assert.equal(isBackendProdFile('backend/internal/integration/auth_test.go'), false);
  assert.equal(isBackendProdFile('scripts/check-go-dead-exports.go'), false);
  assert.equal(isBackendTestFile('backend/internal/records/store_test.go'), true);
  assert.equal(isBackendTestFile('backend/cmd/babylog/cli_test.go'), true);

  assert.equal(isFrontendLogicFile('src/lib/entry-guard.ts'), true);
  assert.equal(isFrontendLogicFile('src/lib/nested/helper.ts'), true);
  assert.equal(isFrontendLogicFile('src/stores/overlays.ts'), true);
  assert.equal(isFrontendLogicFile('src/components/growth/growth-codec.ts'), true);
  assert.equal(isFrontendLogicFile('src/components/quick-record/codecs/feeding.ts'), true);
  assert.equal(isFrontendLogicFile('src/lib/types.d.ts'), false);
  assert.equal(isFrontendLogicFile('src/components/growth/growth-chart.tsx'), false);
  assert.equal(isFrontendLogicFile('src/routes/_app/index.tsx'), false);
  assert.equal(isFrontendTestFile('tests/lib/entry-guard.test.ts'), true);
  assert.equal(isFrontendTestFile('tests/helpers/fixtures.ts'), false);

  // 2. 跨端独立配对：前后端均改生产代码，但仅补了前端测试 -> 仍须提醒后端缺测试。
  const crossStackRes = evaluatePrTestAdvisory([
    'backend/internal/records/store.go',
    'src/lib/entry-guard.ts',
    'tests/lib/entry-guard.test.ts',
  ]);
  assert.equal(crossStackRes.hasAdvisory, true);
  assert.equal(crossStackRes.backendMissingTests, true);
  assert.equal(crossStackRes.frontendMissingTests, false);
  const crossMd = formatAdvisoryMarkdown(crossStackRes);
  assert.ok(crossMd.includes('backend/internal/records/store.go'));
  assert.ok(!crossMd.includes('前端纯 TS 逻辑模块已改动'));

  // 3. 双端均未补测试 -> 双端同时列出。
  const bothMissingRes = evaluatePrTestAdvisory([
    'backend/cmd/babylog/admin.go',
    'src/components/vaccines/vaccine-codec.ts',
  ]);
  assert.equal(bothMissingRes.hasAdvisory, true);
  assert.equal(bothMissingRes.backendMissingTests, true);
  assert.equal(bothMissingRes.frontendMissingTests, true);

  // 4. 双端均已补齐对应测试 -> 无提醒。
  const bothCoveredRes = evaluatePrTestAdvisory([
    'backend/internal/auth/store.go',
    'backend/internal/integration/auth_test.go',
    'src/stores/baby.ts',
    'tests/stores/baby.test.ts',
  ]);
  assert.equal(bothCoveredRes.hasAdvisory, false);

  // 5. 纯文档/UI 视图/工程配置改动 -> 无提醒。
  const uiAndDocsRes = evaluatePrTestAdvisory([
    'docs/testing-guide.md',
    'src/components/app-shell.tsx',
    '.github/workflows/ci.yml',
  ]);
  assert.equal(uiAndDocsRes.hasAdvisory, false);

  // 6. RFC 5988 分页 Link 头解析（含多页、末页与跨源链接拦截）。
  const linkHeader =
    '<https://api.github.com/repositories/1/pulls/99/files?per_page=100&page=2>; rel="next", <https://api.github.com/repositories/1/pulls/99/files?per_page=100&page=4>; rel="last"';
  assert.equal(
    parseNextLink(linkHeader, 'https://api.github.com'),
    'https://api.github.com/repositories/1/pulls/99/files?per_page=100&page=2',
  );
  assert.throws(
    () => parseNextLink('<https://evil.example/files?page=2>; rel="next"', 'https://api.github.com'),
    /跨源分页链接/,
  );
  assert.equal(
    parseNextLink('<https://api.github.com/repositories/1/pulls/99/files?per_page=100&page=1>; rel="prev"'),
    null,
  );
  assert.equal(parseNextLink(null), null);

  console.log('check-pr-test-advisory --self-test passed');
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

async function main() {
  const { selfTest } = parseArgs(process.argv.slice(2));
  if (selfTest) {
    runSelfTest();
    return;
  }

  const repo = process.env.GITHUB_REPOSITORY || '';
  const prNumber = process.env.PR_NUMBER || '';
  const token = process.env.GITHUB_TOKEN || '';
  const apiBaseUrl = process.env.GITHUB_API_URL || DEFAULT_API_BASE_URL;

  if (!repo || !/^\d+$/.test(prNumber)) {
    const notice =
      '### PR 测试配套提醒（Advisory，不阻塞合并）\n\n> 非 Pull Request 上下文或缺少 PR 编号，已跳过检查。\n';
    process.stdout.write(notice);
    appendGitHubStepSummary(notice);
    return;
  }

  try {
    const files = await fetchAllPrFiles(repo, prNumber, token, apiBaseUrl);
    const result = evaluatePrTestAdvisory(files);
    const markdown = formatAdvisoryMarkdown(result);
    process.stdout.write(markdown);
    appendGitHubStepSummary(markdown);
  } catch (err) {
    // Advisory 作业仅提供提示，API 瞬时异常时记录告警但不阻断 PR 合并。
    const msg = err instanceof Error ? err.message : String(err);
    const warnMd = `### PR 测试配套提醒（Advisory，不阻塞合并）\n\n> 拉取 PR 改动文件清单时发生异常（已降级放行）：${msg}\n`;
    console.error(warnMd);
    appendGitHubStepSummary(warnMd);
  }
}

const isDirectExecution = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectExecution) {
  await main();
}
