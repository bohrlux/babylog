#!/usr/bin/env node
/**
 * 轻量免登录 UI 预览与无头截屏运行器（面向存放于 $TMPDIR 的临时预览入口）：
 * 通过 Vite 虚拟模块将外部 preview.tsx 锚定至工作区根目录，直接复用 @/ 别名（含同目录临时辅助模块）与 Tailwind v4；
 * 指定 --out <目录> 时自动探测本机 Chrome/Chromium 并批量输出移动/桌面亮暗态截屏；
 * 指定 --dump-dom 时输出无头渲染后的 DOM 供交互与过渡属性断言；
 * 任一视口发生 Vite 转换错误或页面运行时异常时自动上报并返回非零退出码，结束自动关闭 Vite 服务。
 *
 * 用法：
 *   pnpm verify:ui "$TMP_DIR/preview.tsx" --out "$TMP_DIR"
 *   pnpm verify:ui "$TMP_DIR/preview.tsx" --out "$TMP_DIR" --budget 3500 --no-animations
 *   pnpm verify:ui "$TMP_DIR/preview.tsx" --dump-dom --views mobile-light --budget 3000
 *   pnpm verify:ui "$TMP_DIR/preview.tsx"   # 仅启动临时服务并打印 PREVIEW_URL（Ctrl-C 退出）
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const DEFAULT_VIEWS = ['mobile-light', 'mobile-dark', 'desktop-light', 'desktop-dark'];
const VIRTUAL_URL = '/src/__temp_preview__.tsx';

/**
 * 解析命令行参数并返回结构化配置。
 * @param {string[]} argv
 */
export function parseCliArgs(argv) {
  let entryFile = '';
  let outDir = '';
  let budgetMs = 2500;
  let disableAnimations = false;
  let failOnOverflow = false;
  let failOnSticky = false;
  let dumpDom = false;
  let views = [...DEFAULT_VIEWS];
  let hasExplicitViews = false;
  let selfTest = false;
  let showHelp = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--self-test') {
      selfTest = true;
    } else if (arg === '--help' || arg === '-h') {
      showHelp = true;
    } else if (arg === '--out') {
      outDir = argv[++i] ?? '';
    } else if (arg === '--budget') {
      const parsed = Number.parseInt(argv[++i] ?? '', 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        budgetMs = parsed;
      }
    } else if (arg === '--views') {
      const list = (argv[++i] ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (list.length > 0) {
        views = list;
        hasExplicitViews = true;
      }
    } else if (arg === '--no-animations') {
      disableAnimations = true;
    } else if (arg === '--fail-on-overflow') {
      failOnOverflow = true;
    } else if (arg === '--fail-on-sticky') {
      failOnSticky = true;
    } else if (arg === '--dump-dom') {
      dumpDom = true;
    } else if (arg.startsWith('-')) {
      throw new Error(`未知参数：${arg}`);
    } else if (!entryFile) {
      entryFile = arg;
    }
  }

  // --dump-dom 未显式指定 --views 时默认仅输出单视口 mobile-light，确保 stdout 为单份合法 HTML 文档。
  if (dumpDom && !hasExplicitViews) {
    views = ['mobile-light'];
  }

  return {
    entryFile,
    outDir,
    budgetMs,
    disableAnimations,
    failOnOverflow,
    failOnSticky,
    dumpDom,
    views,
    selfTest,
    showHelp,
  };
}

/**
 * 判断模块导入者是否位于临时预览入口所在目录，使同目录辅助文件也可解析工作区 `@/` 别名。
 * @param {string | undefined} importer
 * @param {string} entryDir
 */
export function isTempHelperImporter(importer, entryDir) {
  if (!importer || !entryDir) return false;
  const cleanImporter = importer.split('?')[0];
  const normalize = (p) => {
    try {
      return fs.realpathSync(p);
    } catch {
      return path.resolve(p);
    }
  };
  const resolvedImporter = normalize(cleanImporter);
  const resolvedDir = normalize(entryDir);
  const rel = path.relative(resolvedDir, resolvedImporter);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * 根据视口名称与宿主机平台生成截屏规格（macOS 无头 Chrome 与 Windows Edge 最小窗宽约 500px，窄屏靠页面内 390px 容器与 Portal 样式约束）。
 * @param {string} viewName
 * @param {string} platform
 */
export function buildViewSpec(viewName, platform = process.platform) {
  const isMobile = viewName.startsWith('mobile-');
  const isDark = viewName.endsWith('-dark');
  const query = new URLSearchParams();
  query.set('view', viewName);
  if (isDark) query.set('theme', 'dark');
  if (isMobile) query.set('viewport', 'mobile');
  const qs = query.toString();
  const windowSize = isMobile ? (platform === 'darwin' || platform === 'win32' ? '500,900' : '390,844') : '1280,900';

  return {
    name: viewName,
    querySuffix: `?${qs}`,
    windowSize,
    fileName: `${viewName}.png`,
  };
}

/**
 * 构造预览页最小 HTML 骨架：
 * - 在 React 挂载前同步写入暗色类名与 390px 窄屏容器约束（覆盖 #root 及挂载于 body 下的 Base UI Drawer/Dialog Portal）；
 * - 通过不受 window.fetch Mock 影响的 navigator.sendBeacon 回报横向溢出（scrollWidth > clientWidth）与页面运行时异常。
 */
export function buildPreviewHtml(disableAnimations, budgetMs = 2500) {
  const animStyle = disableAnimations
    ? '*, *::before, *::after { transition-duration: 0s !important; animation-duration: 0s !important; }'
    : '';
  const probeDelayMs = Math.max(300, budgetMs - 250);
  return [
    '<!doctype html>',
    '<html lang="zh-CN">',
    '<head>',
    '<meta charset="UTF-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    '<script>',
    '(() => {',
    '  const p = new URLSearchParams(window.location.search);',
    "  if (p.get('theme') === 'dark') document.documentElement.classList.add('dark');",
    "  if (p.get('viewport') === 'mobile') document.documentElement.setAttribute('data-preview-mobile', '1');",
    "  const viewName = p.get('view') || '';",
    '  const pageErrors = [];',
    '  let latestOverflows = [];',
    '  let latestStickyDetached = [];',
    '  const sendMetrics = () => {',
    '    if (!viewName || typeof navigator.sendBeacon !== "function") return;',
    '    navigator.sendBeacon("/__preview_metrics", new Blob([JSON.stringify({ view: viewName, overflows: latestOverflows, stickyDetached: latestStickyDetached, errors: pageErrors })], { type: "application/json" }));',
    '  };',
    '  const recordError = (msg) => {',
    '    const text = String(msg || "Unknown error").trim().slice(0, 300);',
    '    if (text && pageErrors.length < 20 && !pageErrors.includes(text)) {',
    '      pageErrors.push(text);',
    '      sendMetrics();',
    '    }',
    '  };',
    '  window.addEventListener("error", (ev) => {',
    '    recordError(ev.message || (ev.error && ev.error.message) || "Uncaught error");',
    '  });',
    '  window.addEventListener("unhandledrejection", (ev) => {',
    '    const reason = ev.reason;',
    '    recordError(reason instanceof Error ? reason.message : String(reason || "Unhandled promise rejection"));',
    '  });',
    '  const probeSticky = () => {',
    '    const maxScroll = document.documentElement.scrollHeight - window.innerHeight;',
    '    if (maxScroll < 160) return [];',
    '    const stickies = [];',
    '    document.querySelectorAll("body *").forEach((el) => {',
    '      if (window.getComputedStyle(el).position !== "sticky") return;',
    '      const rect = el.getBoundingClientRect();',
    '      if (rect.height > 0 && rect.width > 0) stickies.push(el);',
    '    });',
    '    if (stickies.length === 0) return [];',
    '    const prevY = window.scrollY;',
    '    const targetY = Math.min(maxScroll, Math.max(240, Math.round(maxScroll * 0.6)));',
    '    window.scrollTo(0, targetY);',
    '    const detached = [];',
    '    for (const el of stickies) {',
    '      const after = el.getBoundingClientRect();',
    '      if (after.bottom <= 1) {',
    '        const tag = el.tagName.toLowerCase();',
    '        const slot = el.getAttribute("data-slot");',
    '        const cls = typeof el.className === "string" ? el.className.trim().split(/\\s+/).slice(0, 3).join(".") : "";',
    '        detached.push({ selector: slot ? tag + "[data-slot=\\"" + slot + "\\"]" : cls ? tag + "." + cls : tag, scrollY: targetY, bottomAfterScroll: Math.round(after.bottom) });',
    '      }',
    '    }',
    '    window.scrollTo(0, prevY);',
    '    return detached;',
    '  };',
    '  const reportLayoutMetrics = () => {',
    '    const selectors = ["#root", "main", "[data-slot=\\"drawer-content\\"]", "[data-slot=\\"dialog-content\\"]", "[data-slot=\\"alert-dialog-content\\"]"];',
    '    const overflows = [];',
    '    for (const sel of selectors) {',
    '      document.querySelectorAll(sel).forEach((el) => {',
    '        if (el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1) {',
    '          overflows.push({ selector: sel, scrollWidth: Math.round(el.scrollWidth), clientWidth: Math.round(el.clientWidth) });',
    '        }',
    '      });',
    '    }',
    '    latestOverflows = overflows;',
    '    latestStickyDetached = probeSticky();',
    '    sendMetrics();',
    '  };',
    '  window.addEventListener("load", () => {',
    '    window.setTimeout(reportLayoutMetrics, 300);',
    `    window.setTimeout(reportLayoutMetrics, ${probeDelayMs});`,
    '  });',
    '})();',
    '</script>',
    '<style>',
    'html[data-preview-mobile="1"] body { margin: 0; background: var(--background); }',
    'html[data-preview-mobile="1"] #root { width: 390px; max-width: 390px; min-height: 100svh; margin: 0 auto; overflow-x: clip; }',
    'html[data-preview-mobile="1"] [data-slot="drawer-popup"][data-swipe-axis="y"] { width: 390px !important; max-width: 390px !important; left: 0 !important; right: 0 !important; margin-inline: auto !important; }',
    'html[data-preview-mobile="1"] [data-slot="drawer-popup"][data-swipe-axis="x"] { max-width: 390px !important; }',
    'html[data-preview-mobile="1"] [data-slot="drawer-popup"][data-swipe-direction="left"] { left: max(0px, calc((100vw - 390px) / 2)) !important; }',
    'html[data-preview-mobile="1"] [data-slot="drawer-popup"][data-swipe-direction="right"] { right: max(0px, calc((100vw - 390px) / 2)) !important; }',
    'html[data-preview-mobile="1"] [data-slot="dialog-content"], html[data-preview-mobile="1"] [data-slot="alert-dialog-content"] { max-width: calc(390px - 2rem) !important; }',
    animStyle,
    '</style>',
    '</head>',
    '<body>',
    '<div id="root"></div>',
    `<script type="module" src="${VIRTUAL_URL}"></script>`,
    '</body>',
    '</html>',
  ].join('\n');
}

/** 探测本机可用的 Chrome/Chromium 可执行文件路径，优先尊重环境变量 CHROME_BIN。 */
function findChromeBinary() {
  const candidates = [
    process.env.CHROME_BIN,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);

  for (const bin of candidates) {
    if (fs.existsSync(bin)) return bin;
  }
  return '';
}

/** 纯内存解析器自检（零磁盘 IO），防止参数、同目录别名判定与视口规格回归。 */
function runSelfTest() {
  const parsed = parseCliArgs([
    '/tmp/p.tsx',
    '--out',
    '/tmp/shots',
    '--budget',
    '3500',
    '--views',
    'mobile-dark,desktop-light',
    '--no-animations',
    '--fail-on-overflow',
    '--fail-on-sticky',
  ]);
  assert.equal(parsed.entryFile, '/tmp/p.tsx');
  assert.equal(parsed.outDir, '/tmp/shots');
  assert.equal(parsed.budgetMs, 3500);
  assert.equal(parsed.disableAnimations, true);
  assert.equal(parsed.failOnOverflow, true);
  assert.equal(parsed.failOnSticky, true);
  assert.equal(parsed.dumpDom, false);
  assert.deepEqual(parsed.views, ['mobile-dark', 'desktop-light']);
  assert.throws(() => parseCliArgs(['--unknown-flag']));

  const dumpParsed = parseCliArgs(['/tmp/p.tsx', '--dump-dom', '--budget', '3000']);
  assert.equal(dumpParsed.dumpDom, true);
  assert.deepEqual(dumpParsed.views, ['mobile-light']);

  assert.equal(isTempHelperImporter('/tmp/demo/mock.ts', '/tmp/demo'), true);
  assert.equal(isTempHelperImporter('/tmp/demo/sub/mock.ts?t=123', '/tmp/demo'), true);
  assert.equal(isTempHelperImporter('/tmp/other/mock.ts', '/tmp/demo'), false);

  const macMobile = buildViewSpec('mobile-dark', 'darwin');
  assert.equal(macMobile.windowSize, '500,900');
  assert.equal(macMobile.querySuffix, '?view=mobile-dark&theme=dark&viewport=mobile');
  assert.equal(buildViewSpec('mobile-light', 'win32').windowSize, '500,900');

  const linuxMobile = buildViewSpec('mobile-light', 'linux');
  assert.equal(linuxMobile.windowSize, '390,844');
  assert.equal(linuxMobile.querySuffix, '?view=mobile-light&viewport=mobile');

  const desktop = buildViewSpec('desktop-light', 'darwin');
  assert.equal(desktop.windowSize, '1280,900');
  assert.equal(desktop.querySuffix, '?view=desktop-light');

  const html = buildPreviewHtml(true, 4000);
  assert.ok(html.includes('transition-duration: 0s !important'));
  assert.ok(html.includes('data-preview-mobile'));
  assert.ok(html.includes('[data-slot="drawer-popup"][data-swipe-axis="y"]'));
  assert.ok(html.includes('[data-slot="dialog-content"]'));
  assert.ok(html.includes('[data-slot="alert-dialog-content"]'));
  assert.ok(html.includes('/__preview_metrics'));
  assert.ok(html.includes('stickyDetached'));
  assert.ok(html.includes('probeSticky'));
  assert.ok(html.includes('unhandledrejection'));
  assert.ok(html.includes('3750'));
}

async function main() {
  let opts;
  try {
    opts = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
  if (opts.selfTest) {
    runSelfTest();
    console.log('run-ui-preview: self-test passed');
    return;
  }
  if (opts.showHelp || !opts.entryFile) {
    console.log(
      '用法: pnpm verify:ui <临时 preview.tsx> [--out <截图目录>] [--dump-dom] [--views ...] [--budget 2500] [--no-animations] [--fail-on-overflow] [--fail-on-sticky]',
    );
    process.exit(opts.showHelp ? 0 : 1);
  }

  const targetPath = path.resolve(opts.entryFile);
  if (!fs.existsSync(targetPath)) {
    console.error(`找不到临时预览入口: ${targetPath}`);
    process.exit(1);
  }
  const entryDir = fs.realpathSync(path.dirname(targetPath));
  const srcDir = path.resolve(process.cwd(), 'src');

  /** @type {Map<string, Array<{ selector: string, scrollWidth: number, clientWidth: number }>>} */
  const overflowReports = new Map();
  /** @type {Map<string, Array<{ selector: string, scrollY: number, bottomAfterScroll: number }>>} */
  const stickyDetachedReports = new Map();
  /** @type {Map<string, string[]>} */
  const runtimeErrors = new Map();
  /** @type {string[]} */
  let activeViteErrors = [];
  const virtualId = path.resolve(srcDir, '__temp_preview__.tsx').replaceAll('\\', '/');
  const { createLogger, createServer } = await import(
    pathToFileURL(path.resolve(process.cwd(), 'node_modules/vite/dist/node/index.js')).href
  );

  const baseLogger = createLogger('error');
  const customLogger = {
    ...baseLogger,
    error(msg, options) {
      const clean = String(msg).trim().split('\n')[0]?.slice(0, 300);
      if (clean && !activeViteErrors.includes(clean)) {
        activeViteErrors.push(clean);
      }
      baseLogger.error(msg, options);
    },
  };

  const server = await createServer({
    root: process.cwd(),
    server: { host: '127.0.0.1', port: 0, strictPort: false },
    customLogger,
    plugins: [
      {
        name: 'babylog:temp-ui-preview',
        enforce: 'pre',
        async resolveId(id, importer, resolveOpts) {
          if (id === VIRTUAL_URL || id === virtualId) return virtualId;
          // 临时入口的相对导入（如 ./mock-fetch.ts）优先解析到临时目录，未命中再回退工作区 src/。
          if (importer === virtualId && (id.startsWith('./') || id.startsWith('../'))) {
            const candidate = path.resolve(entryDir, id);
            const resolved = await this.resolve(candidate, targetPath, { ...resolveOpts, skipSelf: true });
            if (resolved) return resolved;
          }
          // 临时预览入口同目录下的辅助文件位于仓库外，tsconfigPaths 不会覆盖它，此处显式映射 @/ 到工作区 src/。
          if (id.startsWith('@/') && isTempHelperImporter(importer, entryDir)) {
            const target = path.resolve(srcDir, id.slice(2));
            return this.resolve(target, virtualId, { ...resolveOpts, skipSelf: true });
          }
        },
        load(id) {
          if (id === virtualId) return fs.readFileSync(targetPath, 'utf8');
        },
        configureServer(srv) {
          srv.middlewares.use('/__preview_metrics', (req, res) => {
            if (req.method !== 'POST') {
              res.statusCode = 405;
              res.end();
              return;
            }
            let body = '';
            req.on('data', (chunk) => {
              if (body.length < 32768) body += String(chunk);
            });
            req.on('end', () => {
              try {
                const payload = JSON.parse(body);
                if (typeof payload?.view === 'string') {
                  if (Array.isArray(payload?.overflows)) {
                    overflowReports.set(payload.view, payload.overflows);
                  }
                  if (Array.isArray(payload?.stickyDetached)) {
                    stickyDetachedReports.set(payload.view, payload.stickyDetached);
                  }
                  if (Array.isArray(payload?.errors) && payload.errors.length > 0) {
                    const prev = runtimeErrors.get(payload.view) ?? [];
                    const merged = Array.from(new Set([...prev, ...payload.errors.map(String)]));
                    runtimeErrors.set(payload.view, merged);
                  }
                }
              } catch {
                // 忽略格式异常的临时探测上报
              }
              res.statusCode = 204;
              res.end();
            });
          });
          srv.middlewares.use('/__preview', async (req, res) => {
            const rawHtml = buildPreviewHtml(opts.disableAnimations, opts.budgetMs);
            const html = await srv.transformIndexHtml(req.originalUrl || '/__preview', rawHtml);
            res.statusCode = 200;
            res.setHeader('Content-Type', 'text/html; charset=utf-8');
            res.end(html);
          });
        },
      },
    ],
  });

  await server.listen();
  const address = server.httpServer?.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const baseUrl = `http://127.0.0.1:${port}/__preview`;

  if (!opts.outDir && !opts.dumpDom) {
    console.log(`PREVIEW_URL=${baseUrl}`);
    const shutdown = () => {
      void server.close().finally(() => process.exit(0));
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    return;
  }

  try {
    const chromeBin = findChromeBinary();
    if (!chromeBin) {
      console.error('未检测到本机 Chrome/Chromium（可通过 CHROME_BIN 指定路径），无法执行无头预览');
      process.exitCode = 1;
      return;
    }

    const outDir = opts.outDir ? path.resolve(opts.outDir) : '';
    if (outDir) {
      fs.mkdirSync(outDir, { recursive: true });
    }

    for (const viewName of opts.views) {
      activeViteErrors = [];
      const spec = buildViewSpec(viewName);
      const url = `${baseUrl}${spec.querySuffix}`;
      const chromeArgs = [
        '--headless=new',
        '--disable-gpu',
        `--virtual-time-budget=${opts.budgetMs}`,
        `--window-size=${spec.windowSize}`,
      ];

      if (opts.dumpDom) {
        chromeArgs.push('--dump-dom', url);
        const { stdout } = await execFileAsync(chromeBin, chromeArgs, { maxBuffer: 16 * 1024 * 1024 });
        process.stdout.write(stdout);
      } else {
        const outPath = path.join(outDir, spec.fileName);
        chromeArgs.push(`--screenshot=${outPath}`, url);
        await execFileAsync(chromeBin, chromeArgs);
        console.log(`SHOT ${spec.name} -> ${outPath}`);
      }

      const viewErrors = [...activeViteErrors, ...(runtimeErrors.get(spec.name) ?? [])];
      if (viewErrors.length > 0) {
        console.error(`ERROR ${spec.name} runtime/build errors:\n  ${viewErrors.join('\n  ')}`);
        process.exitCode = 1;
      }

      const overflows = overflowReports.get(spec.name) ?? [];
      if (overflows.length > 0) {
        const summary = overflows.map((o) => `${o.selector} (${o.scrollWidth}>${o.clientWidth})`).join(', ');
        console.error(`WARN ${spec.name} horizontal overflow: ${summary}`);
        if (opts.failOnOverflow) {
          process.exitCode = 1;
        }
      }

      const stickyDetached = stickyDetachedReports.get(spec.name) ?? [];
      if (stickyDetached.length > 0) {
        const summary = stickyDetached
          .map((s) => `${s.selector} (scrollY=${s.scrollY}, bottom=${s.bottomAfterScroll})`)
          .join(', ');
        console.error(`WARN ${spec.name} sticky detached on scroll: ${summary}`);
        if (opts.failOnSticky) {
          process.exitCode = 1;
        }
      }
    }
  } finally {
    await server.close();
  }
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isEntrypoint) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
