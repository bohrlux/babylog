#!/usr/bin/env node
/**
 * 轻量免登录 UI 预览与无头截屏运行器（面向存放于 $TMPDIR 的临时预览入口）：
 * 通过 Vite 虚拟模块将外部 preview.tsx 锚定至工作区根目录，直接复用 @/ 别名与 Tailwind v4；
 * 指定 --out <目录> 时自动探测本机 Chrome/Chromium 并批量输出移动/桌面亮暗态截屏，结束自动关闭 Vite 服务。
 *
 * 用法：
 *   pnpm verify:ui "$TMP_DIR/preview.tsx" --out "$TMP_DIR"
 *   pnpm verify:ui "$TMP_DIR/preview.tsx" --out "$TMP_DIR" --budget 3500 --no-animations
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
  let views = [...DEFAULT_VIEWS];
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
      if (list.length > 0) views = list;
    } else if (arg === '--no-animations') {
      disableAnimations = true;
    } else if (!arg.startsWith('-') && !entryFile) {
      entryFile = arg;
    }
  }

  return { entryFile, outDir, budgetMs, disableAnimations, views, selfTest, showHelp };
}

/**
 * 根据视口名称与宿主机平台生成截屏规格（macOS Chrome 与 Windows Edge 最小窗宽约 500px，窄屏靠页面内 390px 容器约束）。
 * @param {string} viewName
 * @param {string} platform
 */
export function buildViewSpec(viewName, platform = process.platform) {
  const isMobile = viewName.startsWith('mobile-');
  const isDark = viewName.endsWith('-dark');
  const query = new URLSearchParams();
  if (isDark) query.set('theme', 'dark');
  if (isMobile) query.set('viewport', 'mobile');
  const qs = query.toString();
  const windowSize = isMobile ? (platform === 'darwin' || platform === 'win32' ? '500,900' : '390,844') : '1280,900';

  return {
    name: viewName,
    querySuffix: qs ? `?${qs}` : '',
    windowSize,
    fileName: `${viewName}.png`,
  };
}

/** 构造预览页最小 HTML 骨架：在 React 挂载前同步写入暗色类名与窄屏容器样式，避免首帧闪烁。 */
export function buildPreviewHtml(disableAnimations) {
  const animStyle = disableAnimations
    ? '*, *::before, *::after { transition-duration: 0s !important; animation-duration: 0s !important; }'
    : '';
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
    '})();',
    '</script>',
    '<style>',
    'html[data-preview-mobile="1"] body { margin: 0; background: var(--background); }',
    'html[data-preview-mobile="1"] #root { width: 390px; max-width: 390px; min-height: 100svh; margin: 0 auto; overflow-x: clip; }',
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

/** 纯内存解析器自检（零磁盘 IO），防止参数与视口规格回归。 */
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
  ]);
  assert.equal(parsed.entryFile, '/tmp/p.tsx');
  assert.equal(parsed.outDir, '/tmp/shots');
  assert.equal(parsed.budgetMs, 3500);
  assert.equal(parsed.disableAnimations, true);
  assert.deepEqual(parsed.views, ['mobile-dark', 'desktop-light']);

  const macMobile = buildViewSpec('mobile-dark', 'darwin');
  assert.equal(macMobile.windowSize, '500,900');
  assert.equal(macMobile.querySuffix, '?theme=dark&viewport=mobile');
  assert.equal(buildViewSpec('mobile-light', 'win32').windowSize, '500,900');

  const linuxMobile = buildViewSpec('mobile-light', 'linux');
  assert.equal(linuxMobile.windowSize, '390,844');
  assert.equal(linuxMobile.querySuffix, '?viewport=mobile');

  const desktop = buildViewSpec('desktop-light', 'darwin');
  assert.equal(desktop.windowSize, '1280,900');
  assert.equal(desktop.querySuffix, '');

  const html = buildPreviewHtml(true);
  assert.ok(html.includes('transition-duration: 0s !important'));
  assert.ok(html.includes('data-preview-mobile'));
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.selfTest) {
    runSelfTest();
    console.log('run-ui-preview: self-test passed');
    return;
  }
  if (opts.showHelp || !opts.entryFile) {
    console.log('用法: pnpm verify:ui <临时 preview.tsx> [--out <截图目录>] [--budget 2500] [--no-animations]');
    process.exit(opts.showHelp ? 0 : 1);
  }

  const targetPath = path.resolve(opts.entryFile);
  if (!fs.existsSync(targetPath)) {
    console.error(`找不到临时预览入口: ${targetPath}`);
    process.exit(1);
  }

  const virtualId = path.resolve(process.cwd(), 'src/__temp_preview__.tsx').replaceAll('\\', '/');
  const { createServer } = await import(
    pathToFileURL(path.resolve(process.cwd(), 'node_modules/vite/dist/node/index.js')).href
  );

  const server = await createServer({
    root: process.cwd(),
    server: { host: '127.0.0.1', port: 0, strictPort: false },
    logLevel: 'error',
    plugins: [
      {
        name: 'babylog:temp-ui-preview',
        enforce: 'pre',
        resolveId(id) {
          if (id === VIRTUAL_URL || id === virtualId) return virtualId;
        },
        load(id) {
          if (id === virtualId) return fs.readFileSync(targetPath, 'utf8');
        },
        configureServer(srv) {
          srv.middlewares.use('/__preview', async (req, res) => {
            const rawHtml = buildPreviewHtml(opts.disableAnimations);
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

  if (!opts.outDir) {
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
      console.error('未检测到本机 Chrome/Chromium（可通过 CHROME_BIN 指定路径），无法生成无头截图');
      process.exitCode = 1;
      return;
    }

    const outDir = path.resolve(opts.outDir);
    fs.mkdirSync(outDir, { recursive: true });

    for (const viewName of opts.views) {
      const spec = buildViewSpec(viewName);
      const outPath = path.join(outDir, spec.fileName);
      const url = `${baseUrl}${spec.querySuffix}`;
      await execFileAsync(chromeBin, [
        '--headless=new',
        '--disable-gpu',
        `--virtual-time-budget=${opts.budgetMs}`,
        `--window-size=${spec.windowSize}`,
        `--screenshot=${outPath}`,
        url,
      ]);
      console.log(`SHOT ${spec.name} -> ${outPath}`);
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
