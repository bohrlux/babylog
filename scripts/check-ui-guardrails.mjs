#!/usr/bin/env node
/**
 * 前端设计系统与无障碍轻量词法门禁（跳过注释，避免解释性注释触发误报）：
 * 1. 禁止硬编码 Tailwind 原始色阶（bg/text/border-<color>-<scale>）；
 * 2. 禁止移动端不兼容视口单位（min-h-screen / h-screen / 100vh）；
 * 3. 守住移动端 60fps 合成器红线（禁用 backdrop-blur 与 transition-all）；
 * 4. 禁止业务代码对 QuickChip 传入字面量恒真 active / active={true}（一次性动作按钮应改用 Button，避免误标 aria-pressed="true"）。
 *
 * 用法：
 *   node scripts/check-ui-guardrails.mjs
 *   node scripts/check-ui-guardrails.mjs --self-test
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const RAW_PALETTE_RE =
  /(?<![A-Za-z0-9_-])(?:bg|text|border)-(?:red|blue|green|yellow|amber|orange|purple|pink|gray|slate|zinc|neutral|stone|emerald|teal|cyan|sky|indigo|violet|rose|lime)-[0-9]{1,3}(?![A-Za-z0-9_-])/;
const VIEWPORT_UNIT_RE = /(?<![A-Za-z0-9_-])(?:min-h-screen|h-screen|100vh)(?![A-Za-z0-9_-])/;
const BACKDROP_BLUR_RE = /(?<![A-Za-z0-9_-])backdrop-blur(?![A-Za-z0-9_-])/;
const TRANSITION_ALL_RE = /(?<![A-Za-z0-9_-])transition-all(?![A-Za-z0-9_-])/;
const QUICK_CHIP_TAG_RE = /<QuickChip\b([\s\S]*?)>/g;
const LITERAL_TRUE_ACTIVE_RE = /(?:^|[\s\n])active(?:\s*=\s*\{\s*true\s*\})?(?=[\s\n/>]|$)/;

/**
 * 清除源码中的单行与块级注释（同时保留字符串字面量内的 `//` / `/*` 与原始换行数以维持准确行号）。
 * @param {string} source
 * @param {boolean} isCss
 */
export function stripCommentsPreserveLines(source, isCss = false) {
  let out = '';
  let i = 0;
  const len = source.length;
  /** @type {string | null} */
  let quote = null;

  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < len) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      i++;
      continue;
    }

    if (ch === "'" || ch === '"' || (!isCss && ch === '`')) {
      quote = ch;
      out += ch;
      i++;
      continue;
    }

    if (!isCss && ch === '/' && next === '/') {
      i += 2;
      while (i < len && source[i] !== '\n') {
        i++;
      }
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out += '\n';
        i++;
      }
      i += 2;
      continue;
    }

    out += ch;
    i++;
  }

  return out;
}

/** 计算指定字符偏移对应的 1-based 行号。 */
function lineNumberAt(text, offset) {
  let line = 1;
  for (let i = 0; i < offset; i++) {
    if (text[i] === '\n') line++;
  }
  return line;
}

/**
 * 对单份源码执行注释无关的 UI 设计系统与 QuickChip 无障碍检查，返回违规明细列表。
 * @param {string} filePath
 * @param {string} source
 * @returns {string[]}
 */
export function checkUiSource(filePath, source) {
  const isCss = filePath.endsWith('.css');
  const isTsx = filePath.endsWith('.tsx');
  const normalizedPath = filePath.split(path.sep).join('/');
  const cleaned = stripCommentsPreserveLines(source, isCss);
  const lines = cleaned.split(/\r?\n/);
  /** @type {string[]} */
  const violations = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNo = i + 1;
    if (RAW_PALETTE_RE.test(line)) {
      violations.push(
        `${normalizedPath}:${lineNo}: 禁止硬编码 Tailwind 原始色阶，请改用语义主题 Token（${line.trim()}）`,
      );
    }
    if (VIEWPORT_UNIT_RE.test(line)) {
      violations.push(`${normalizedPath}:${lineNo}: 移动端视口请改用 svh/dvh 替代 h-screen/100vh（${line.trim()}）`);
    }
    if (BACKDROP_BLUR_RE.test(line)) {
      violations.push(
        `${normalizedPath}:${lineNo}: 禁用高开销 backdrop-blur，请改用语义 overlay-scrim 或高不透明底色（${line.trim()}）`,
      );
    }
    if (TRANSITION_ALL_RE.test(line)) {
      violations.push(
        `${normalizedPath}:${lineNo}: 禁用宽泛 transition-all，请收窄为显式属性（如 transition-colors）（${line.trim()}）`,
      );
    }
  }

  if (isTsx && !normalizedPath.startsWith('src/components/ui/')) {
    QUICK_CHIP_TAG_RE.lastIndex = 0;
    for (const match of cleaned.matchAll(QUICK_CHIP_TAG_RE)) {
      const attrs = match[1] ?? '';
      if (LITERAL_TRUE_ACTIVE_RE.test(attrs)) {
        const lineNo = lineNumberAt(cleaned, match.index ?? 0);
        violations.push(
          `${normalizedPath}:${lineNo}: QuickChip 禁止传入字面量恒真 active/active={true}（一次性动作按钮请改用 Button，避免误标 aria-pressed="true"）`,
        );
      }
    }
  }

  return violations;
}

/** 递归扫描目录下符合条件的前端源码文件。 */
function walkFiles(dir) {
  /** @type {string[]} */
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full));
    } else if (entry.isFile() && /\.(?:ts|tsx|css)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out.sort();
}

/** 纯内存自检：覆盖词边界/注释放行正向用例与缩进/多行违规负向用例。 */
function runSelfTest() {
  // 正向用例：注释中提及禁用词、非词边界标识符、动态 active 表达式与 URL 字符串均不误报。
  const cleanTsx = `
    // 严禁使用 backdrop-blur、transition-all、h-screen、bg-red-500
    /* 多行注释说明：
       100vh 与 backdrop-blur 不应触发误报
       <QuickChip active onClick={noop} />
    */
    const docsUrl = "https://example.com/guide";
    const tokenName = "my-backdrop-blur-token transition-all-custom h-screen-offset bg-red-5000";
    export function Demo({ isAll, onPick }: { isAll: boolean; onPick: () => void }) {
      return (
        <div>
          {/* 吸顶栏采用高不透明底色替代 backdrop-blur */}
          <QuickChip variant="outline" active={isAll} onClick={onPick}>全部</QuickChip>
          <QuickChip active={false} onClick={onPick}>未选中</QuickChip>
        </div>
      );
    }
  `;
  assert.deepEqual(checkUiSource('src/components/demo.tsx', cleanTsx), []);

  // 正向用例：CSS 注释中的禁用词不误报。
  const cleanCss = `
    /* 避免使用 100vh 与 backdrop-blur */
    .surface { min-height: 100svh; }
  `;
  assert.deepEqual(checkUiSource('src/styles/demo.css', cleanCss), []);

  // 负向用例：缩进样式违规与多行字面量 QuickChip active 均须精准拦截。
  const badTsx = `
    export function Bad() {
      return (
        <div className="min-h-screen bg-red-500 backdrop-blur transition-all">
          <QuickChip
            variant="outline"
            active
            onClick={() => {}}
          >
            回今天
          </QuickChip>
          <QuickChip active={true} onClick={() => {}}>固定激活</QuickChip>
        </div>
      );
    }
  `;
  const badViolations = checkUiSource('src/components/bad.tsx', badTsx);
  assert.equal(badViolations.length, 6, `预期命中 6 项违规，实际：${badViolations.join('\n')}`);
  assert.ok(badViolations.some((v) => v.includes('原始色阶')));
  assert.ok(badViolations.some((v) => v.includes('svh/dvh')));
  assert.ok(badViolations.some((v) => v.includes('backdrop-blur')));
  assert.ok(badViolations.some((v) => v.includes('transition-all')));
  assert.equal(badViolations.filter((v) => v.includes('QuickChip')).length, 2);

  console.log('check-ui-guardrails --self-test passed');
}

function main() {
  let selfTest = false;
  for (const arg of process.argv.slice(2)) {
    if (arg === '--self-test') {
      selfTest = true;
    } else {
      console.error(`未知参数：${arg}（仅支持 --self-test）`);
      process.exit(1);
    }
  }

  if (selfTest) {
    runSelfTest();
    return;
  }

  /** @type {string[]} */
  const allViolations = [];
  for (const file of walkFiles('src')) {
    const content = fs.readFileSync(file, 'utf8');
    allViolations.push(...checkUiSource(file, content));
  }

  if (allViolations.length > 0) {
    console.error(`UI design-system & a11y guardrail check failed:\n  ${allViolations.join('\n  ')}`);
    process.exit(1);
  }
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isEntrypoint) {
  main();
}
