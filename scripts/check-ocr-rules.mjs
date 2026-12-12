#!/usr/bin/env node
/**
 * 零外部依赖的 OpenCodeReview 规则（.opencodereview/rule.json）离线防漂移门禁：
 * 1. 校验合法 JSON 与严格字段白名单（顶层仅限 include / exclude / rules，规则项仅限 path / rule / merge_system_rule）；
 * 2. 校验每条规则具备非空 path 与内联 rule，防止误填外部 .md/.txt 路径被上游解析器静默清空；
 * 3. 校验 glob 语法符合上游 doublestar 与单组花括号展开约束，拦截重复规则、首条命中遮蔽及 exclude 覆盖 include。
 * 支持 `--self-test` 运行纯内存边界自检（零磁盘 IO）。
 */
import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_RULE_PATH = '.opencodereview/rule.json';
const ALLOWED_TOP_KEYS = new Set(['include', 'exclude', 'rules']);
const ALLOWED_RULE_KEYS = new Set(['path', 'rule', 'merge_system_rule']);
const FILE_PATH_RULE_EXT_RE = /\.(?:md|txt|markdown)$/i;

/** 判断值是否为普通 JSON 对象（排除 null 与数组）。 */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 校验并展开上游支持的单组 `{a,b}` 花括号 glob，返回展开后的模式列表。 */
function validateAndExpandPattern(pattern, label, errors) {
  if (typeof pattern !== 'string' || pattern.length === 0 || pattern.trim() !== pattern) {
    errors.push(`${label} 必须为不含首尾空白的非空字符串`);
    return [];
  }
  if (pattern.includes('\\')) {
    errors.push(`${label}（${pattern}）禁止包含反斜杠，请统一使用 POSIX "/" 分隔符`);
    return [];
  }
  if (pattern.startsWith('/')) {
    errors.push(`${label}（${pattern}）禁止以 "/" 开头，请使用仓库根目录相对路径`);
    return [];
  }

  let depth = 0;
  let groupCount = 0;
  let openIdx = -1;
  let closeIdx = -1;
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '{') {
      if (depth > 0) {
        errors.push(`${label}（${pattern}）不支持嵌套花括号展开`);
        return [];
      }
      depth = 1;
      groupCount++;
      if (groupCount === 1) openIdx = i;
    } else if (ch === '}') {
      if (depth === 0) {
        errors.push(`${label}（${pattern}）存在未配对的 "}"`);
        return [];
      }
      depth = 0;
      if (groupCount === 1) closeIdx = i;
    }
  }
  if (depth !== 0) {
    errors.push(`${label}（${pattern}）存在未闭合的 "{"`);
    return [];
  }
  if (groupCount > 1) {
    errors.push(`${label}（${pattern}）包含 ${groupCount} 组花括号，上游 OCR 仅展开首组 "{...}"，请拆分为多条规则`);
    return [];
  }
  if (groupCount === 0) {
    return [pattern];
  }

  const prefix = pattern.slice(0, openIdx);
  const suffix = pattern.slice(closeIdx + 1);
  const options = pattern.slice(openIdx + 1, closeIdx).split(',');
  if (options.length < 2 || options.some((opt) => opt.trim().length === 0 || opt !== opt.trim())) {
    errors.push(`${label}（${pattern}）的花括号选项必须包含至少 2 个非空、无首尾空白的分支`);
    return [];
  }
  const seenOptions = new Set();
  for (const opt of options) {
    const key = opt.toLowerCase();
    if (seenOptions.has(key)) {
      errors.push(`${label}（${pattern}）的花括号存在重复分支 "${opt}"`);
      return [];
    }
    seenOptions.add(key);
  }
  return options.map((opt) => `${prefix}${opt}${suffix}`);
}

/** 将已展开花括号的单条 doublestar glob 编译为大小写不敏感正则（与上游 doublestar.Match 对齐）。 */
function compileGlob(expandedPattern) {
  let regex = '^';
  const s = expandedPattern.toLowerCase();
  for (let i = 0; i < s.length; i++) {
    if ((i === 0 || s[i - 1] === '/') && s.startsWith('**/', i)) {
      regex += '(?:.*/)?';
      i += 2;
      continue;
    }
    if (s.startsWith('/**', i) && i + 3 === s.length) {
      regex += '(?:/.*)?';
      i += 2;
      continue;
    }
    if (s.startsWith('**', i)) {
      regex += '.*';
      i += 1;
      continue;
    }
    const ch = s[i];
    if (ch === '*') {
      regex += '[^/]*';
    } else if (ch === '?') {
      regex += '[^/]';
    } else if (/[.+^$()|[\]\\{}]/.test(ch)) {
      regex += `\\${ch}`;
    } else {
      regex += ch;
    }
  }
  regex += '$';
  return new RegExp(regex);
}

/** 为已展开的 glob 构造代表性探针路径，用于检测前置宽泛规则遮蔽或 exclude 覆盖 include。 */
function buildProbePath(expandedPattern) {
  return expandedPattern
    .toLowerCase()
    .replaceAll('**/', 'a/')
    .replaceAll('/**', '/a/b')
    .replaceAll('**', 'a/b')
    .replaceAll('*', 'sample')
    .replaceAll('?', 'x');
}

/** 检测内联 rule 文本是否误触发上游 OCR 的文件路径启发式（无换行、无空格且以 .md/.txt/.markdown 结尾）。 */
function looksLikeRuleFileRef(ruleText) {
  return !ruleText.includes('\n') && !ruleText.includes(' ') && FILE_PATH_RULE_EXT_RE.test(ruleText);
}

/** 将展开后的 glob 去重并编译为正则条目；命中重复时写入违规列表并跳过。 */
function registerExpandedPatterns(raw, expandedList, index, labelPrefix, seenExpanded, errors) {
  /** @type {Array<{ index: number, raw: string, expanded: string, regex: RegExp }>} */
  const entries = [];
  for (const expanded of expandedList) {
    const key = expanded.toLowerCase();
    if (seenExpanded.has(key)) {
      const firstIdx = seenExpanded.get(key);
      errors.push(`${labelPrefix}[${index}]（${raw}）与 ${labelPrefix}[${firstIdx}] 展开后的模式 "${expanded}" 重复`);
      continue;
    }
    seenExpanded.set(key, index);
    entries.push({ index, raw, expanded, regex: compileGlob(expanded) });
  }
  return entries;
}

/** 校验 include / exclude 字符串数组并返回去重后的展开模式条目。 */
function validatePatternArray(arr, fieldName, errors) {
  if (!Array.isArray(arr)) {
    errors.push(`顶层字段 "${fieldName}" 必须为字符串数组`);
    return [];
  }
  /** @type {Array<{ index: number, raw: string, expanded: string, regex: RegExp }>} */
  const compiled = [];
  const seenExpanded = new Map();
  for (let i = 0; i < arr.length; i++) {
    const raw = arr[i];
    const expandedList = validateAndExpandPattern(raw, `${fieldName}[${i}]`, errors);
    if (expandedList.length === 0) continue;
    compiled.push(...registerExpandedPatterns(raw, expandedList, i, fieldName, seenExpanded, errors));
  }
  return compiled;
}

/** 对原始 JSON 文本执行完整离线校验，返回违规列表与已解析配置对象。 */
function validateOcrRuleConfig(rawText) {
  /** @type {string[]} */
  const errors = [];
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    errors.push(`JSON 解析失败：${err instanceof Error ? err.message : String(err)}`);
    return { errors, config: null };
  }

  if (!isPlainObject(parsed)) {
    errors.push('根节点必须为 JSON 对象');
    return { errors, config: null };
  }

  for (const key of Object.keys(parsed)) {
    if (!ALLOWED_TOP_KEYS.has(key)) {
      errors.push(`存在未受支持的顶层字段 "${key}"（仅允许 include / exclude / rules）`);
    }
  }

  const includePatterns = parsed.include === undefined ? [] : validatePatternArray(parsed.include, 'include', errors);
  const excludePatterns = parsed.exclude === undefined ? [] : validatePatternArray(parsed.exclude, 'exclude', errors);

  for (const inc of includePatterns) {
    const probe = buildProbePath(inc.expanded);
    const blocker = excludePatterns.find((exc) => exc.regex.test(probe));
    if (blocker) {
      errors.push(
        `include 模式 "${inc.raw}" 会被更高优先级的 exclude 模式 "${blocker.raw}" 提前拦截（探针路径：${probe}）`,
      );
    }
  }

  if (!Array.isArray(parsed.rules) || parsed.rules.length === 0) {
    errors.push('顶层必须包含非空的 "rules" 数组');
    return { errors, config: null };
  }

  /** @type {Array<{ index: number, raw: string, expanded: string, regex: RegExp }>} */
  const compiledRules = [];
  const seenExpandedRulePaths = new Map();

  for (let i = 0; i < parsed.rules.length; i++) {
    const entry = parsed.rules[i];
    const prefix = `rules[${i}]`;
    if (!isPlainObject(entry)) {
      errors.push(`${prefix} 必须为 JSON 对象`);
      continue;
    }
    for (const key of Object.keys(entry)) {
      if (!ALLOWED_RULE_KEYS.has(key)) {
        errors.push(`${prefix} 存在未受支持的字段 "${key}"（仅允许 path / rule / merge_system_rule）`);
      }
    }

    const expandedPaths = validateAndExpandPattern(entry.path, `${prefix}.path`, errors);

    if (typeof entry.rule !== 'string' || entry.rule.trim().length === 0) {
      errors.push(`${prefix}.rule 必须为非空字符串`);
    } else if (looksLikeRuleFileRef(entry.rule.trim())) {
      errors.push(`${prefix}.rule（${entry.rule.trim()}）疑似外部文件路径引用，本仓约定规则正文全部内联在 rule.json`);
    }

    if (entry.merge_system_rule !== undefined && typeof entry.merge_system_rule !== 'boolean') {
      errors.push(`${prefix}.merge_system_rule 必须为布尔值`);
    }

    const registered = registerExpandedPatterns(entry.path, expandedPaths, i, 'rules', seenExpandedRulePaths, errors);
    for (const ruleItem of registered) {
      const probe = buildProbePath(ruleItem.expanded);
      const shadower = compiledRules.find((prev) => prev.index < i && prev.regex.test(probe));
      if (shadower) {
        errors.push(
          `${prefix}.path（${entry.path}）会被前置规则 rules[${shadower.index}]（${shadower.raw}）按首条命中遮蔽（探针路径：${probe}）`,
        );
      }
      compiledRules.push(ruleItem);
    }
  }

  return { errors, config: parsed };
}

/**
 * 解析并校验命令行参数：仅支持 `--self-test` 或单个可选目标文件路径。
 * @returns {{ ok: true, selfTest: boolean, targetArg: string } | { ok: false, error: string }}
 */
function parseCliArgs(argv) {
  let selfTest = false;
  /** @type {string[]} */
  const positional = [];
  for (const arg of argv) {
    if (arg === '--self-test') {
      selfTest = true;
    } else if (arg.startsWith('-')) {
      return { ok: false, error: `不支持的命令行选项 "${arg}"（仅支持 --self-test 或单个目标文件路径）` };
    } else {
      positional.push(arg);
    }
  }
  if (selfTest && positional.length > 0) {
    return { ok: false, error: '`--self-test` 模式不接受额外的文件路径参数' };
  }
  if (positional.length > 1) {
    return { ok: false, error: `至多接受 1 个目标文件路径，收到 ${positional.length} 个` };
  }
  return { ok: true, selfTest, targetArg: positional[0] ?? DEFAULT_RULE_PATH };
}

/** 运行纯内存正负向边界自检，确保规则校验脚本本身无漏检与误报。 */
function runSelfTest() {
  const validConfig = JSON.stringify({
    include: ['backend/**/*_test.go', 'tests/**/*.test.ts'],
    exclude: ['docs/**', '**/*.md', 'src/routeTree.gen.ts'],
    rules: [
      {
        path: 'backend/**/*_test.go',
        rule: '对照 docs/testing-guide.md 核查测试可信度与回读终态。',
        merge_system_rule: true,
      },
      {
        path: 'backend/internal/database/migrations/**/*.sql',
        rule: '核查 SQLite 迁移幂等性与外键约束。',
        merge_system_rule: true,
      },
      {
        path: 'backend/**/*.go',
        rule: '核查事务边界、Select 清空可空列与 :babyId 隔离。',
        merge_system_rule: true,
      },
      {
        path: 'src/**/*.{ts,tsx}',
        rule: '核查 React 19 Ref 同步与提交防误关锁。',
        merge_system_rule: true,
      },
      {
        path: '{scripts,.githooks}/**',
        rule: '核查 POSIX Shell 引号安全与退出码。',
        merge_system_rule: false,
      },
    ],
  });

  const minimalValidConfig = JSON.stringify({
    rules: [{ path: 'backend/**/*.go', rule: '仅保留必需字段的最小合法配置。' }],
  });

  for (const [label, sample] of [
    ['完整配置', validConfig],
    ['省略可选字段最小配置', minimalValidConfig],
  ]) {
    const { errors: validErrors } = validateOcrRuleConfig(sample);
    if (validErrors.length > 0) {
      console.error(`check-ocr-rules --self-test 正向用例「${label}」误报：`, validErrors);
      process.exit(1);
    }
  }

  // 非路径段边界的 `**/` 不得退化为可选斜杠而误匹配无斜杠字符串。
  if (compileGlob('a/foo**/bar').test('a/foobar')) {
    console.error('check-ocr-rules --self-test glob 编译边界异常：a/foo**/bar 不应匹配 a/foobar');
    process.exit(1);
  }

  const badCliFlag = parseCliArgs(['--selftest']);
  if (badCliFlag.ok || !badCliFlag.error.includes('不支持的命令行选项')) {
    console.error('check-ocr-rules --self-test 未拦截未知 CLI 选项：', badCliFlag);
    process.exit(1);
  }
  const extraCliArgs = parseCliArgs(['a.json', 'b.json']);
  if (extraCliArgs.ok || !extraCliArgs.error.includes('至多接受 1 个目标文件路径')) {
    console.error('check-ocr-rules --self-test 未拦截多余位置参数：', extraCliArgs);
    process.exit(1);
  }

  /** @type {Array<{ name: string, input: string, expect: string }>} */
  const negativeCases = [
    {
      name: '非法 JSON',
      input: '{ broken json',
      expect: 'JSON 解析失败',
    },
    {
      name: '顶层拼写错误字段',
      input: JSON.stringify({
        includes: ['backend/**/*_test.go'],
        rules: [{ path: 'backend/**/*.go', rule: '规则正文' }],
      }),
      expect: '未受支持的顶层字段 "includes"',
    },
    {
      name: '空 rules 数组',
      input: JSON.stringify({ rules: [] }),
      expect: '非空的 "rules" 数组',
    },
    {
      name: '规则项拼写错误与非法类型',
      input: JSON.stringify({
        rules: [{ path: 'backend/**/*.go', rule: '规则正文', mergeSystemRule: true }],
      }),
      expect: '未受支持的字段 "mergeSystemRule"',
    },
    {
      name: 'merge_system_rule 非布尔值',
      input: JSON.stringify({
        rules: [{ path: 'backend/**/*.go', rule: '规则正文', merge_system_rule: 'true' }],
      }),
      expect: 'merge_system_rule 必须为布尔值',
    },
    {
      name: '空 rule 正文',
      input: JSON.stringify({
        rules: [{ path: 'backend/**/*.go', rule: '   ' }],
      }),
      expect: 'rules[0].rule 必须为非空字符串',
    },
    {
      name: '误填外部 md 路径引用',
      input: JSON.stringify({
        rules: [{ path: 'backend/**/*.go', rule: '.opencodereview/rules/go.md' }],
      }),
      expect: '疑似外部文件路径引用',
    },
    {
      name: '路径包含反斜杠',
      input: JSON.stringify({
        rules: [{ path: 'backend\\**\\*.go', rule: '规则正文' }],
      }),
      expect: '禁止包含反斜杠',
    },
    {
      name: '路径以斜杠开头',
      input: JSON.stringify({
        rules: [{ path: '/backend/**/*.go', rule: '规则正文' }],
      }),
      expect: '禁止以 "/" 开头',
    },
    {
      name: '未闭合花括号',
      input: JSON.stringify({
        rules: [{ path: 'src/**/*.{ts,tsx', rule: '规则正文' }],
      }),
      expect: '未闭合的 "{"',
    },
    {
      name: '嵌套花括号',
      input: JSON.stringify({
        rules: [{ path: 'src/**/*.{ts,{tsx,jsx}}', rule: '规则正文' }],
      }),
      expect: '不支持嵌套花括号展开',
    },
    {
      name: '花括号仅单个分支',
      input: JSON.stringify({
        rules: [{ path: 'src/**/*.{ts}', rule: '规则正文' }],
      }),
      expect: '至少 2 个非空、无首尾空白的分支',
    },
    {
      name: '花括号含空分支',
      input: JSON.stringify({
        rules: [{ path: 'src/**/*.{ts,}', rule: '规则正文' }],
      }),
      expect: '至少 2 个非空、无首尾空白的分支',
    },
    {
      name: '花括号含重复分支',
      input: JSON.stringify({
        rules: [{ path: 'src/**/*.{ts,TS}', rule: '规则正文' }],
      }),
      expect: '花括号存在重复分支',
    },
    {
      name: '多组花括号超出上游展开能力',
      input: JSON.stringify({
        rules: [{ path: '{src,tests}/**/*.{ts,tsx}', rule: '规则正文' }],
      }),
      expect: '仅展开首组',
    },
    {
      name: 'exclude 展开后模式重复',
      input: JSON.stringify({
        exclude: ['src/**/*.ts', 'src/**/*.{ts,tsx}'],
        rules: [{ path: 'backend/**/*.go', rule: '规则正文' }],
      }),
      expect: 'exclude[1]（src/**/*.{ts,tsx}）与 exclude[0] 展开后的模式 "src/**/*.ts" 重复',
    },
    {
      name: '展开后规则路径重复',
      input: JSON.stringify({
        rules: [
          { path: 'src/**/*.ts', rule: '规则 A' },
          { path: 'src/**/*.{ts,tsx}', rule: '规则 B' },
        ],
      }),
      expect: '展开后的模式 "src/**/*.ts" 重复',
    },
    {
      name: '首条命中规则遮蔽（Go 生产规则排在测试规则之前）',
      input: JSON.stringify({
        rules: [
          { path: 'backend/**/*.go', rule: '生产规则' },
          { path: 'backend/**/*_test.go', rule: '测试规则' },
        ],
      }),
      expect: '会被前置规则 rules[0]',
    },
    {
      name: 'exclude 覆盖 include',
      input: JSON.stringify({
        include: ['tests/**/*.test.ts'],
        exclude: ['tests/**'],
        rules: [{ path: 'tests/**/*.test.ts', rule: '测试规则' }],
      }),
      expect: '会被更高优先级的 exclude 模式 "tests/**" 提前拦截',
    },
  ];

  for (const tc of negativeCases) {
    const { errors: errs } = validateOcrRuleConfig(tc.input);
    const joined = errs.join('\n');
    if (!joined.includes(tc.expect)) {
      console.error(`check-ocr-rules --self-test 负向用例「${tc.name}」未命中预期错误：`, {
        expect: tc.expect,
        actual: errs,
      });
      process.exit(1);
    }
  }
}

const cli = parseCliArgs(process.argv.slice(2));
if (!cli.ok) {
  console.error(`OpenCodeReview 规则校验参数错误：${cli.error}`);
  process.exit(1);
}

if (cli.selfTest) {
  runSelfTest();
  process.exit(0);
}

const targetArg = cli.targetArg;
const resolvedPath = path.resolve(process.cwd(), targetArg);

let rawText;
try {
  const stat = fs.statSync(resolvedPath);
  if (!stat.isFile()) {
    console.error(`OpenCodeReview 规则路径不是普通文件：${targetArg}`);
    process.exit(1);
  }
  rawText = fs.readFileSync(resolvedPath, 'utf8');
} catch (err) {
  if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') {
    console.error(`OpenCodeReview 规则文件不存在：${targetArg}`);
  } else {
    console.error(
      `无法读取 OpenCodeReview 规则文件（${targetArg}）：${err instanceof Error ? err.message : String(err)}`,
    );
  }
  process.exit(1);
}

const { errors, config } = validateOcrRuleConfig(rawText);

if (errors.length > 0) {
  console.error(`OpenCodeReview 规则校验未通过（${targetArg}）：`);
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

console.log(
  `check-ocr-rules: ok (${config.rules.length} rules, ${config.include?.length ?? 0} include, ${config.exclude?.length ?? 0} exclude)`,
);
