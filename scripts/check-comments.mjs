#!/usr/bin/env node
/**
 * 零外部依赖的中文注释轻量静态门禁（仅拦截确定性格式与变更叙事违规，不以注释覆盖率或字数为指标）：
 * 1. Go 生产代码（backend/cmd 与 backend/internal 非测试文件）：
 *    - 每个包具备规范中文 `// Package <name>` 包注释；
 *    - 顶层导出符号（导出函数、导出类型的导出方法、导出类型、单行导出 var/const）具备以符号名开头的中文 Go Doc；
 *    - 禁止英文分隔栏、非指令纯英文注释及确定性过程时态词/行首变更叙事前缀。
 * 2. 全部 Go 测试与 Go 工具脚本（backend 下所有 *_test.go 与 scripts/*.go）：
 *    - 禁止英文分隔栏、非指令纯英文注释及确定性过程时态词/行首变更叙事前缀（不强制单测与脚本写 Go Doc，集成测试顶层场景模板由 check-spec-refs.mjs 校验）。
 * 3. 前端业务代码、前端单测与 Node 脚本（src/ 排除自动生成文件与 components/ui/，含 tests/*.ts、vite.config.ts、vitest.config.ts 与 scripts/ 递归子目录下全部 *.mjs，含 scripts/ci/*.mjs）：
 *    - 禁止英文分隔栏、非指令纯英文注释及确定性过程时态词/行首变更叙事前缀；
 *    - 导出符号紧上方若编写说明注释须使用 JSDoc，避免误用 // 行注释（无注释的导出保持放行）。
 * 4. Shell 脚本与 Git Hooks（scripts/ 递归子目录下全部 *.sh，含 scripts/ci/*.sh，及 .githooks/*）：
 *    - 按连续 `#` 注释块校验（跳过 shebang 与 `shellcheck` 指令），禁止英文分隔栏、非指令纯英文注释及确定性过程时态词/行首变更叙事前缀。
 * 支持 `--self-test` 运行纯内存解析器边界自检（零磁盘 IO、防回归）；遇到未知命令行选项立即非零退出。
 */
import fs from 'node:fs';
import path from 'node:path';
import { classifyLines } from './lib/go-lexer.mjs';

const repoRoot = process.cwd();
const CJK_RE = /[\u4e00-\u9fff]/;
const ENGLISH_WORD_RE = /[A-Za-z]{3,}/;
const ENGLISH_BANNER_RE = /^[=\-*#]{3,}.*[A-Za-z]{2,}/;
// 仅收录零歧义的变更叙事词；故意排除「本次提交」（前端表单提交语义）及宽泛词（如单独的“回归”“旧版”），避免误伤静态业务约束。
const PROCESS_TENSE_RE =
  /(?:重构后|改造后|拆分后|迁移后|替代原先|替代旧(?:版|逻辑|实现)|第\s*[0-9一二三四五六七八九十]+\s*期|本\s*[Pp][Rr]\b|本次(?:修复|重构|改造|改动|变更))/;
const NARRATIVE_PREFIX_RE = /^(?:[-*•]\s*|\d+[.)、]\s*)?(?:回归|修复说明|历史变更|旧实现|热修复|临时修复)[：:]/;
const TOOL_DIRECTIVE_RE = /^(?:biome-ignore|@ts-|eslint-)/;
const TS_EXPORT_DECL_RE =
  /^export\s+(?:default\s+)?(?:abstract\s+)?(?:async\s+)?(?:function|const|type|interface|class|enum)\b/;

/** 递归收集目录下匹配条件的文件路径，收集完毕后统一升序排序。 */
function walkFiles(dir, predicate) {
  /** @type {string[]} */
  const out = [];
  function visit(current) {
    if (!fs.existsSync(current)) return;
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        visit(full);
      } else if (entry.isFile() && predicate(full)) {
        out.push(full);
      }
    }
  }
  visit(dir);
  return out.sort();
}

/** 判断一行注释正文是否为工具指令或 URL 标记（不参与自然语言规则检查）。 */
function isDirectiveOrUrlComment(commentText) {
  const s = commentText.trim();
  if (!s) return true;
  return /^(?:go:|nolint|cross-table:|Spec:|biome-ignore|@ts-|eslint-|shellcheck|@type\b|@returns\b|@param\b|https?:\/\/)/.test(
    s,
  );
}

/** 判断一行注释正文是否为允许的非中文工具指令、JSDoc 类型标注或纯代码/URL 标记。 */
function isAllowedNonCjkComment(commentText) {
  if (isDirectiveOrUrlComment(commentText)) return true;
  return !ENGLISH_WORD_RE.test(commentText.trim());
}

/** 校验单行自然语言注释正文，拦截确定性变更叙事前缀与过程时态词。 */
function checkNarrativeCommentLine(rel, lineNo, commentText, errors) {
  const prefixMatch = commentText.match(NARRATIVE_PREFIX_RE);
  if (prefixMatch) {
    errors.push(`${rel}:${lineNo} - 注释请只描述当前静态事实，避免使用变更叙事前缀（命中 "${prefixMatch[0]}"）`);
    return;
  }
  const tenseMatch = commentText.match(PROCESS_TENSE_RE);
  if (tenseMatch) {
    errors.push(`${rel}:${lineNo} - 注释请使用静态事实描述，避免残留过程时态或变更叙事词（命中 "${tenseMatch[0]}"）`);
  }
}

/**
 * 校验连续单行 // 注释块与独立块注释：
 * - 英文分隔栏（如 `// === UI ===`）逐行拦截；
 * - 非指令注释按连续块整体判断是否含中文，避免多行中文注释中的单行代码/枚举示例误报；
 * - 按行拦截高置信度变更叙事前缀与过程时态词，确保行注释与多行块注释均保持静态事实描述。
 */
function checkCommentBlocks(rel, classified, errors) {
  for (let i = 0; i < classified.length; i++) {
    const cur = classified[i];
    if (cur.kind === 'block_comment' && cur.blockBody) {
      const innerEntries = cur.blockBody
        .replace(/^\s*\/\*\*?/, '')
        .replace(/\*\/[\s\S]*$/, '')
        .split(/\r?\n/)
        .map((l, idx) => ({
          lineNo: cur.lineNo + idx,
          text: l.replace(/^\s*\*?\s*/, '').trim(),
        }))
        .filter((entry) => entry.text.length > 0);
      const hasEnglishProse = innerEntries.some((entry) => !isAllowedNonCjkComment(entry.text));
      const hasCjkProse = innerEntries.some((entry) => !isDirectiveOrUrlComment(entry.text) && CJK_RE.test(entry.text));
      if (hasEnglishProse && !hasCjkProse) {
        errors.push(`${rel}:${cur.lineNo} - 检测到纯英文块注释，请统一使用中文说明意图`);
      }
      for (const entry of innerEntries) {
        if (!isDirectiveOrUrlComment(entry.text)) {
          checkNarrativeCommentLine(rel, entry.lineNo, entry.text, errors);
        }
      }
      continue;
    }

    if (cur.kind !== 'line_comment') continue;

    let end = i;
    while (end + 1 < classified.length && classified[end + 1].kind === 'line_comment') {
      end++;
    }
    let hasEnglishProse = false;
    let hasCjkProse = false;
    for (let k = i; k <= end; k++) {
      const commentText = classified[k].raw.trim().slice(2).trim();
      if (ENGLISH_BANNER_RE.test(commentText) && !CJK_RE.test(commentText)) {
        errors.push(`${rel}:${classified[k].lineNo} - 禁止使用英文分隔栏注释，请改为中文`);
        continue;
      }
      if (!isDirectiveOrUrlComment(commentText)) {
        checkNarrativeCommentLine(rel, classified[k].lineNo, commentText, errors);
        if (CJK_RE.test(commentText)) hasCjkProse = true;
      }
      if (!isAllowedNonCjkComment(commentText)) {
        hasEnglishProse = true;
      }
    }
    if (hasEnglishProse && !hasCjkProse) {
      errors.push(`${rel}:${cur.lineNo} - 检测到纯英文行注释，请统一使用中文说明意图`);
    }
    i = end;
  }
}

/** 判断 Go 注释行是否为编译器或静态检查指令（不计入 Go Doc 正文）。 */
function isGoDirectiveComment(trimmed) {
  return /^\/\/(?:go:|nolint\b)/.test(trimmed);
}

/** 提取某 Go 声明行紧上方连续的 // 文档注释块（自动跳过 //go: 与 //nolint 指令）。 */
function readPrecedingGoDoc(classified, declIndex) {
  let end = declIndex - 1;
  while (end >= 0 && classified[end].kind === 'line_comment' && isGoDirectiveComment(classified[end].raw.trim())) {
    end--;
  }
  if (end < 0 || classified[end].kind !== 'line_comment') {
    return null;
  }
  let start = end;
  while (start > 0) {
    const prev = classified[start - 1];
    if (prev.kind !== 'line_comment' || isGoDirectiveComment(prev.raw.trim())) break;
    start--;
  }
  return classified.slice(start, end + 1).map((item) => item.raw.trim());
}

/** 校验单个 Go 生产文件内容并更新所在包注释统计。 */
function inspectGoContent(rel, dir, content, pkgStats, errors) {
  const classified = classifyLines(content, { supportSingleQuoteString: false });
  checkCommentBlocks(rel, classified, errors);

  for (let i = 0; i < classified.length; i++) {
    const item = classified[i];
    if (item.kind !== 'code') continue;

    const raw = item.raw;
    const lineNo = item.lineNo;

    // 1. 包声明与包注释（严格匹配列 0 顶层声明）
    const pkgMatch = raw.match(/^package\s+(\w+)/);
    if (pkgMatch) {
      const pkgName = pkgMatch[1];
      const cur = pkgStats.get(dir) ?? { pkgName, hasDoc: false, sampleFile: rel };
      const doc = readPrecedingGoDoc(classified, i);
      if (doc) {
        cur.hasDoc = true;
        if (!new RegExp(`^//\\s*Package\\s+${pkgName}\\b`).test(doc[0])) {
          errors.push(`${rel}:${lineNo} - Go 包注释须以 "// Package ${pkgName} ..." 开头`);
        }
        if (!CJK_RE.test(doc.join(' '))) {
          errors.push(`${rel}:${lineNo} - Go 包注释须使用中文说明包职责`);
        }
      }
      pkgStats.set(dir, cur);
      continue;
    }

    // 2. 顶层导出符号 Go Doc 校验（严格匹配列 0，避免误伤函数内局部大写常量/类型；支持泛型接收者）
    /** @type {string | null} */
    let exportedSym = null;
    const methodMatch = raw.match(/^func\s+\(\s*(?:\w+\s+)?\*?([A-Z]\w*)(?:\[[^\]]+\])?\s*\)\s+([A-Z]\w*)\b/);
    if (methodMatch) {
      exportedSym = methodMatch[2];
    } else {
      const declMatch = raw.match(/^(?:func|type|var|const)\s+([A-Z]\w*)\b/);
      if (declMatch) {
        exportedSym = declMatch[1];
      }
    }

    if (exportedSym) {
      const doc = readPrecedingGoDoc(classified, i);
      if (!doc) {
        errors.push(`${rel}:${lineNo} - Go 导出符号 ${exportedSym} 缺少中文 Go Doc 注释`);
      } else {
        if (!new RegExp(`^//\\s*${exportedSym}\\b`).test(doc[0])) {
          errors.push(`${rel}:${lineNo} - Go Doc 注释须以符号名 "${exportedSym}" 开头`);
        }
        if (!CJK_RE.test(doc.join(' '))) {
          errors.push(`${rel}:${lineNo} - Go 导出符号 ${exportedSym} 的注释须使用中文`);
        }
      }
    }
  }
}

/** 校验单个 TS/TSX/JS 文件的英文注释残留及导出符号误用 // 替代 JSDoc。 */
function inspectTsContent(rel, content, errors) {
  const classified = classifyLines(content, { supportSingleQuoteString: true });
  checkCommentBlocks(rel, classified, errors);

  for (let i = 1; i < classified.length; i++) {
    const item = classified[i];
    if (item.kind !== 'code' || !TS_EXPORT_DECL_RE.test(item.raw)) continue;

    // 向上跳过工具指令行（biome-ignore / @ts- / eslint-）再判断是否紧贴非指令 // 注释
    let prevIdx = i - 1;
    while (
      prevIdx >= 0 &&
      classified[prevIdx].kind === 'line_comment' &&
      TOOL_DIRECTIVE_RE.test(classified[prevIdx].raw.trim().slice(2).trim())
    ) {
      prevIdx--;
    }
    if (prevIdx >= 0 && classified[prevIdx].kind === 'line_comment') {
      errors.push(`${rel}:${item.lineNo} - TS/TSX 导出符号的文档注释请使用 JSDoc (/** ... */) 而非 // 行注释`);
    }
  }
}

/** 检查 Go 生产代码包注释、顶层导出 Go Doc 与纯英文注释，返回扫描文件数。 */
function checkGoProd(errors) {
  const goFiles = [
    ...walkFiles(path.join(repoRoot, 'backend', 'cmd'), (f) => f.endsWith('.go') && !f.endsWith('_test.go')),
    ...walkFiles(path.join(repoRoot, 'backend', 'internal'), (f) => f.endsWith('.go') && !f.endsWith('_test.go')),
  ];

  /** @type {Map<string, { pkgName: string, hasDoc: boolean, sampleFile: string }>} */
  const pkgStats = new Map();

  for (const full of goFiles) {
    const rel = path.relative(repoRoot, full);
    inspectGoContent(rel, path.dirname(rel), fs.readFileSync(full, 'utf8'), pkgStats, errors);
  }

  for (const [dir, info] of pkgStats.entries()) {
    if (!info.hasDoc) {
      errors.push(`${info.sampleFile} (${dir}) - Go 包 ${info.pkgName} 缺少中文 "// Package ${info.pkgName}" 包注释`);
    }
  }
  return goFiles.length;
}

/** 校验单个 Go 测试或 Go 脚本文件的中文注释纯度（拦截纯英文注释、英文分隔栏与确定性变更叙事）。 */
function inspectGoNonProdContent(rel, content, errors) {
  const classified = classifyLines(content, { supportSingleQuoteString: false });
  checkCommentBlocks(rel, classified, errors);
}

/** 检查全部 Go 测试（含单测、store_test、集成测试与 CLI 测试）与 scripts/*.go，返回扫描文件数。 */
function checkGoTestsAndScripts(errors) {
  const files = [
    ...walkFiles(path.join(repoRoot, 'backend'), (f) => f.endsWith('_test.go')),
    ...walkFiles(path.join(repoRoot, 'scripts'), (f) => f.endsWith('.go')),
  ];

  for (const full of files) {
    const rel = path.relative(repoRoot, full);
    inspectGoNonProdContent(rel, fs.readFileSync(full, 'utf8'), errors);
  }
  return files.length;
}

/** 校验单个 Shell 脚本或 Git Hook 的连续 `#` 注释块（跳过 shebang 与工具指令）。 */
function inspectShellContent(rel, content, errors) {
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed.startsWith('#') || trimmed.startsWith('#!')) continue;

    let end = i;
    while (end + 1 < lines.length) {
      const next = lines[end + 1].trim();
      if (!next.startsWith('#') || next.startsWith('#!')) break;
      end++;
    }

    let hasEnglishProse = false;
    let hasCjkProse = false;
    for (let k = i; k <= end; k++) {
      const commentText = lines[k].trim().replace(/^#\s*/, '').trim();
      if (!commentText) continue;
      if (ENGLISH_BANNER_RE.test(commentText) && !CJK_RE.test(commentText)) {
        errors.push(`${rel}:${k + 1} - 禁止使用英文分隔栏注释，请改为中文`);
        continue;
      }
      if (!isDirectiveOrUrlComment(commentText)) {
        checkNarrativeCommentLine(rel, k + 1, commentText, errors);
        if (CJK_RE.test(commentText)) hasCjkProse = true;
      }
      if (!isAllowedNonCjkComment(commentText)) {
        hasEnglishProse = true;
      }
    }
    if (hasEnglishProse && !hasCjkProse) {
      errors.push(`${rel}:${i + 1} - 检测到纯英文行注释，请统一使用中文说明意图`);
    }
    i = end;
  }
}

/** 检查 Shell 脚本（含 scripts/ci/*.sh）与 Git Hooks 的中文注释规范，返回扫描文件数。 */
function checkShellScripts(errors) {
  const ciShellFiles = walkFiles(path.join(repoRoot, 'scripts', 'ci'), (f) => f.endsWith('.sh'));
  if (ciShellFiles.length === 0) {
    errors.push('scripts/ci/ 未扫描到任何 *.sh 脚本，请检查 CI 脚本目录完整性');
  }
  const files = [
    ...walkFiles(path.join(repoRoot, 'scripts'), (f) => f.endsWith('.sh')),
    ...walkFiles(path.join(repoRoot, '.githooks'), () => true),
  ];

  for (const full of files) {
    const rel = path.relative(repoRoot, full);
    inspectShellContent(rel, fs.readFileSync(full, 'utf8'), errors);
  }
  return files.length;
}

/**
 * 解析并校验命令行参数：仅支持可选 `--self-test`，拒绝未知选项或位置参数。
 * @returns {{ ok: true, selfTest: boolean } | { ok: false, error: string }}
 */
function parseCliArgs(argv) {
  let selfTest = false;
  for (const arg of argv) {
    if (arg === '--self-test') {
      selfTest = true;
    } else {
      return { ok: false, error: `不支持的命令行参数 "${arg}"（仅支持 --self-test）` };
    }
  }
  return { ok: true, selfTest };
}

/** 检查前端业务代码、前端配置与 Node 脚本（含 scripts/ci/*.mjs），返回扫描文件数。 */
function checkTsAndScripts(errors) {
  const uiDir = `${path.join(repoRoot, 'src', 'components', 'ui')}${path.sep}`;
  const routeTree = path.join(repoRoot, 'src', 'routeTree.gen.ts');

  const ciMjsFiles = walkFiles(path.join(repoRoot, 'scripts', 'ci'), (f) => f.endsWith('.mjs'));
  if (ciMjsFiles.length === 0) {
    errors.push('scripts/ci/ 未扫描到任何 *.mjs 脚本，请检查 CI 契约测试目录完整性');
  }

  const files = [
    ...walkFiles(
      path.join(repoRoot, 'src'),
      (f) => (f.endsWith('.ts') || f.endsWith('.tsx')) && f !== routeTree && !f.startsWith(uiDir),
    ),
    ...walkFiles(path.join(repoRoot, 'scripts'), (f) => f.endsWith('.mjs')),
    path.join(repoRoot, 'vite.config.ts'),
    path.join(repoRoot, 'vitest.config.ts'),
  ].filter((f) => fs.existsSync(f));

  for (const full of files) {
    const rel = path.relative(repoRoot, full);
    inspectTsContent(rel, fs.readFileSync(full, 'utf8'), errors);
  }
  return files.length;
}

/** 检查前端 L1 纯逻辑单测及测试辅助文件（tests/），返回扫描文件数。 */
function checkTsTests(errors) {
  const files = walkFiles(path.join(repoRoot, 'tests'), (f) => f.endsWith('.ts') || f.endsWith('.tsx'));

  for (const full of files) {
    const rel = path.relative(repoRoot, full);
    inspectTsContent(rel, fs.readFileSync(full, 'utf8'), errors);
  }
  return files.length;
}

/** 纯内存解析器边界自检（零磁盘 IO），防止后续调整门禁引入误报或漏报回归。 */
function runSelfTest() {
  /** @type {string[]} */
  const passErrors = [];
  const passPkgStats = new Map();
  inspectGoContent(
    'demo/ok.go',
    'demo',
    [
      '// Package demo 验证局部大写声明与原始字符串不误报。',
      'package demo',
      '',
      '// Run 正常导出方法。',
      '//nolint:unused',
      'func Run() string {',
      '\tconst LocalConst = 1',
      '\ttype LocalRow struct{}',
      '\ts := `',
      '/* unclosed block comment inside raw string',
      '// pure english line inside raw string',
      'type FakeExport int',
      '`',
      '\treturn s',
      '}',
    ].join('\n'),
    passPkgStats,
    passErrors,
  );
  inspectTsContent(
    'src/ok.ts',
    [
      '/** 兼容旧版 Node.js scrypt 哈希参数，防止边界回归并展示本次提交将落库的记录条数。 */',
      'export const compatOk = true;',
      '// 同步防重入锁：防止高频连点触发重复请求，避免回归问题。',
      '// 本 PRAGMA 配置开启 SQLite WAL 模式。',
      'function withIndentedDirective() {',
      '  /* @ts-ignore',
      '   * @type {string}',
      '   */',
      '  return 1;',
      '}',
      'const tpl = `',
      '/* unclosed',
      'export const Fake = 1;',
      '`;',
      'export const real = tpl;',
    ].join('\n'),
    passErrors,
  );
  inspectTsContent(
    'tests/ok.test.ts',
    [
      "import { describe, expect, it } from 'vitest';",
      '// 校验步进控件单调性（不反向增大），用例字符串中的英文标识不触发误报。',
      "describe('stepNumericText', () => {",
      "  it('handles min < stepMin monotonicity', () => {",
      "    expect('ok').toBe('ok');",
      '  });',
      '});',
    ].join('\n'),
    passErrors,
  );
  inspectShellContent(
    'scripts/ok.sh',
    [
      '#!/bin/sh',
      '# 顶部中文用途说明：',
      '#   pnpm release 0.1.0 --dry-run',
      '# shellcheck disable=SC2086',
      'echo "ok"',
    ].join('\n'),
    passErrors,
  );
  if (passErrors.length > 0) {
    console.error('check-comments --self-test 正向边界用例出现误报：', passErrors);
    process.exit(1);
  }

  const badCli = parseCliArgs(['--selftest']);
  if (badCli.ok || !badCli.error.includes('不支持的命令行参数')) {
    console.error('check-comments --self-test 未拦截未知 CLI 参数：', badCli);
    process.exit(1);
  }

  /** @type {string[]} */
  const failErrors = [];
  const failPkgStats = new Map();
  inspectGoContent(
    'demo/bad.go',
    'demo',
    [
      '// Package demo 验证违规拦截。',
      'package demo',
      '',
      '// === UI ===',
      '// 回归：空输入曾导致崩溃。',
      '// - 临时修复: 跳过空值校验。',
      '',
      'func MissingDoc() {}',
    ].join('\n'),
    failPkgStats,
    failErrors,
  );
  inspectGoNonProdContent(
    'integration/bad_test.go',
    [
      'package integration_test',
      '',
      '/*',
      ' * 测试场景：验证登录。',
      ' * 1. 回归：旧逻辑未清理过期 Cookie。',
      ' */',
      '// verify login response',
      'func TestDemo() {}',
    ].join('\n'),
    failErrors,
  );
  inspectTsContent(
    'tests/ok.test.ts',
    [
      "import { describe, expect, it } from 'vitest';",
      '// 校验步进控件单调性（不反向增大），用例字符串中的英文标识不触发误报。',
      "describe('stepNumericText', () => {",
      "  it('handles min < stepMin monotonicity', () => {",
      "    expect('ok').toBe('ok');",
      '  });',
      '});',
    ].join('\n'),
    passErrors,
  );
  inspectShellContent(
    'scripts/bad.sh',
    [
      '#!/bin/sh',
      '# === Setup ===',
      '',
      '# pure english shell comment',
      '',
      '# 回归：旧脚本未清理临时目录。',
      'echo "bad"',
    ].join('\n'),
    failErrors,
  );
  inspectTsContent(
    'src/bad.ts',
    [
      '// 误用行注释',
      '// biome-ignore lint/suspicious/noExplicitAny: test',
      'export default function Foo() {}',
      '/** 重构后的旧注释残留。 */',
      'export const bar = 1;',
      '/** 替代原先的旧实现。 */',
      'export const baz = 2;',
      '/**',
      ' * 正常说明首行。',
      ' * 回归：提交中点击遮罩会误关抽屉。',
      ' */',
      'export const drawer = 3;',
      '// 本次修复顺手清理脏状态。',
      '// 迁移后统一读取新字段。',
      '// 详情见本 PR 说明。',
      '// 详情见本 pr 说明。',
      'function indentedBlockBad() {',
      '  /* 回归：缩进多行块注释首行也要拦截。',
      '   * 第二行正常说明。',
      '   */',
      '  return 1;',
      '}',
      'const helper = 4;',
    ].join('\n'),
    failErrors,
  );
  inspectTsContent(
    'scripts/ci/bad.mjs',
    ['// pure english comment inside ci script', 'export function helper() {}'].join('\n'),
    failErrors,
  );
  inspectShellContent(
    'scripts/ci/bad.sh',
    ['#!/bin/sh', '# pure english comment inside ci shell', 'echo ok'].join('\n'),
    failErrors,
  );
  inspectTsContent(
    'tests/bad.test.ts',
    [
      '// verify edge case in pure english',
      'function run() {',
      '  // 回归：旧逻辑未校验负数。',
      '  return true;',
      '}',
    ].join('\n'),
    failErrors,
  );
  const joined = failErrors.join('\n');
  const expectedAssertions = [
    '英文分隔栏',
    'MissingDoc',
    '纯英文行注释',
    'JSDoc',
    '命中 "重构后"',
    '命中 "替代原先"',
    '命中 "本次修复"',
    '命中 "迁移后"',
    '命中 "本 PR"',
    '命中 "本 pr"',
    'demo/bad.go:5 - 注释请只描述当前静态事实，避免使用变更叙事前缀（命中 "回归："）',
    'demo/bad.go:6 - 注释请只描述当前静态事实，避免使用变更叙事前缀（命中 "- 临时修复:"）',
    'integration/bad_test.go:5 - 注释请只描述当前静态事实，避免使用变更叙事前缀（命中 "1. 回归："）',
    'scripts/bad.sh:2 - 禁止使用英文分隔栏注释，请改为中文',
    'scripts/bad.sh:4 - 检测到纯英文行注释，请统一使用中文说明意图',
    'scripts/bad.sh:6 - 注释请只描述当前静态事实，避免使用变更叙事前缀（命中 "回归："）',
    'scripts/ci/bad.mjs:1 - 检测到纯英文行注释，请统一使用中文说明意图',
    'scripts/ci/bad.sh:2 - 检测到纯英文行注释，请统一使用中文说明意图',
    'src/bad.ts:10 - 注释请只描述当前静态事实，避免使用变更叙事前缀（命中 "回归："）',
    'src/bad.ts:18 - 注释请只描述当前静态事实，避免使用变更叙事前缀（命中 "回归："）',
    'tests/bad.test.ts:1 - 检测到纯英文行注释，请统一使用中文说明意图',
    'tests/bad.test.ts:3 - 注释请只描述当前静态事实，避免使用变更叙事前缀（命中 "回归："）',
  ];
  const missingAssertions = expectedAssertions.filter((needle) => !joined.includes(needle));
  if (missingAssertions.length > 0) {
    console.error('check-comments --self-test 负向边界用例漏检：', { missingAssertions, failErrors });
    process.exit(1);
  }
}

const cli = parseCliArgs(process.argv.slice(2));
if (!cli.ok) {
  console.error(`中文注释门禁参数错误：${cli.error}`);
  process.exit(1);
}

if (cli.selfTest) {
  runSelfTest();
  process.exit(0);
}

/** @type {string[]} */
const errors = [];
const goFileCount = checkGoProd(errors);
const goTestAndScriptCount = checkGoTestsAndScripts(errors);
const tsFileCount = checkTsAndScripts(errors);
const tsTestCount = checkTsTests(errors);
const shellFileCount = checkShellScripts(errors);

if (goFileCount === 0 || goTestAndScriptCount === 0 || tsFileCount === 0 || tsTestCount === 0 || shellFileCount === 0) {
  console.error(
    `中文注释门禁异常：扫描到的目标文件为空（Go=${goFileCount}, GoTests+Scripts=${goTestAndScriptCount}, TS/JS=${tsFileCount}, TSTests=${tsTestCount}, Shell=${shellFileCount}），请检查目录路径`,
  );
  process.exit(1);
}

if (errors.length > 0) {
  console.error('中文注释门禁校验未通过：');
  for (const err of errors) {
    console.error(`  ${err}`);
  }
  process.exit(1);
}

console.log(
  `check-comments: ok (${goFileCount} Go / ${goTestAndScriptCount} Go tests+scripts / ${tsFileCount} TS+JS / ${tsTestCount} TS tests / ${shellFileCount} Shell files)`,
);
