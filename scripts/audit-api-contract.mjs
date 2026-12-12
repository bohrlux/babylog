#!/usr/bin/env node
/**
 * 零外部依赖的前后端 API 契约只读审计工具：
 * 1. 解析 backend/internal/httpapi/ 注册的全部 HTTP 接口（方法 + 归一化路径），核对 src/lib/ 是否均存在实际调用；
 * 2. 扫描后端领域模型响应结构体的 json 标签字段，核对 src/ 运行时代码（排除纯类型声明与注释）是否存在消费引用，
 *    并对 OpenSpec 显式约定的保留字段单独分组展示，避免误删契约字段。
 *
 * 用法：
 *   node scripts/audit-api-contract.mjs            # 输出完整审计报告（只读，退出码 0）
 *   node scripts/audit-api-contract.mjs --strict   # 存在未引用接口或未豁免未消费响应字段时退出码 1
 *   node scripts/audit-api-contract.mjs --self-test # 运行纯内存解析器自检
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const repoRoot = process.cwd();
const RECORD_CATEGORIES = ['feeding', 'sleep', 'care', 'health'];
// DEV-05以前的创建端点继续服务旧客户端与公开API，主规格明确保留其兼容契约。
const COMPATIBILITY_ENDPOINTS = new Set(
  ['batch', ...RECORD_CATEGORIES].map((category) => `POST /api/babies/:param/records/${category}`),
);

/**
 * OpenSpec 主规格明确要求返回、前端当前仅保留类型声明的响应字段白名单。
 * 键格式为 `<package>.<Struct>.<json_field>`，值为对应规格出处。
 */
const OPENSPEC_RESERVED_FIELDS = new Map([
  ['baby.Profile.created_at', 'openspec/specs/baby-profile/spec.md（宝宝档案响应契约字段）'],
  ['dashboard.PeriodActiveDays.care_days', 'openspec/specs/dashboard-insights/spec.md（周期活跃天数三类分项）'],
]);

/** 仅用于反序列化请求体或内部配置的 Go 结构体后缀，不作为响应字段消费检查目标。 */
const REQUEST_ONLY_STRUCT_RE = /(?:Input|Request|Filter|Options|Config)$/;

/** 非业务响应模型的基础设施 Go 包排除表（其余 backend/internal/* 目录自动纳入响应字段审计）。 */
const INFRA_INTERNAL_PKGS = new Set(['config', 'database', 'httpapi', 'integration', 'testutil', 'timeutil', 'webui']);

/**
 * 自动发现 backend/internal/ 下的全部 Go 领域包目录（排除纯基础设施包），新增领域包无需手工维护清单。
 * @param {string} internalDir
 */
export function discoverDomainPackages(internalDir) {
  if (!fs.existsSync(internalDir)) return [];
  return fs
    .readdirSync(internalDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !INFRA_INTERNAL_PKGS.has(entry.name))
    .map((entry) => entry.name)
    .sort();
}

/** 递归枚举目录下满足条件的文件并按路径升序返回。 */
function walkFiles(dir, predicate) {
  /** @type {string[]} */
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, predicate));
    } else if (entry.isFile() && predicate(full)) {
      out.push(full);
    }
  }
  return out.sort();
}

/** 归一化路径参数与尾部斜杠，将 `:babyId` / `${id}` 等统一折叠为 `:param` 以便跨栈比对。 */
export function normalizeApiPath(rawPath) {
  const withoutQuery = rawPath.split('?')[0] ?? rawPath;
  const normalized = withoutQuery
    .replace(/\$\{[^}]+\}/g, ':param')
    .replace(/:[A-Za-z0-9_]+/g, ':param')
    .replace(/\/+/g, '/')
    .replace(/\/$/, '');
  return normalized || '/';
}

/** 拼接路由前缀与子路径，保留规范的单斜杠分隔。 */
function joinRoutePath(prefix, subPath) {
  const base = prefix.replace(/\/$/, '');
  if (!subPath) return base || '/';
  const child = subPath.startsWith('/') ? subPath : `/${subPath}`;
  return `${base}${child}`.replace(/\/+/g, '/');
}

/**
 * 从 router.go 与各 handler 源码解析全部已注册的 Gin HTTP 路由（含 Group 嵌套、registerRoutes 与泛型 CRUD 注册）。
 * @param {string} routerSource
 * @param {Record<string, string>} handlerSources 文件名到源码的映射
 * @returns {Array<{ method: string, path: string, normalized: string, source: string }>}
 */
export function parseBackendRoutes(routerSource, handlerSources) {
  /** @type {Map<string, string>} */
  const groupPrefixes = new Map();
  /** @type {Array<{ method: string, path: string, normalized: string, source: string }>} */
  const routes = [];
  /** @type {Array<{ prefix: string, handlerFile: string }>} */
  const delegatedRegistrations = [];

  /** 记录路由条目并生成归一化签名。 */
  function addRoute(method, fullPath, source) {
    routes.push({
      method,
      path: fullPath,
      normalized: `${method} ${normalizeApiPath(fullPath)}`,
      source,
    });
  }

  // 解析 router.go 中的 Group 链与直接注册的路由
  for (const rawLine of routerSource.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('//')) continue;

    const groupMatch = line.match(/^(\w+)\s*:=\s*(\w+)\.Group\("([^"]*)"/);
    if (groupMatch) {
      const [, varName, parentVar, seg] = groupMatch;
      const parentPrefix = parentVar === 'r' ? '' : (groupPrefixes.get(parentVar) ?? '');
      groupPrefixes.set(varName, joinRoutePath(parentPrefix, seg));
      continue;
    }

    const directRoute = line.match(/^(\w+)\.(GET|POST|PUT|PATCH|DELETE)\("([^"]*)"/);
    if (directRoute) {
      const [, groupVar, method, seg] = directRoute;
      const prefix = groupPrefixes.get(groupVar) ?? '';
      addRoute(method, joinRoutePath(prefix, seg), 'router.go');
      continue;
    }

    const delegateVar = line.match(/^(\w+)\.registerRoutes\((\w+)\)/);
    if (delegateVar) {
      const [, handlerVar, groupVar] = delegateVar;
      delegatedRegistrations.push({
        prefix: groupPrefixes.get(groupVar) ?? '',
        handlerFile: handlerVar,
      });
      continue;
    }

    const delegateInline = line.match(/^(\w+)\.registerRoutes\((\w+)\.Group\("([^"]*)"\)\)/);
    if (delegateInline) {
      const [, handlerVar, parentVar, seg] = delegateInline;
      const parentPrefix = groupPrefixes.get(parentVar) ?? '';
      delegatedRegistrations.push({
        prefix: joinRoutePath(parentPrefix, seg),
        handlerFile: handlerVar,
      });
    }
  }

  // 根据 handler 变量名映射其对应的 *_handler.go 文件
  /** @type {Record<string, string>} */
  const varToFile = {};
  for (const match of routerSource.matchAll(/(\w+)\s*:=\s*new([A-Z]\w+)Handler\(/g)) {
    const varName = match[1];
    const stem = match[2].replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
    const candidate = `${stem}_handler.go`;
    if (handlerSources[candidate]) {
      varToFile[varName] = candidate;
    }
  }

  for (const reg of delegatedRegistrations) {
    const fileName = varToFile[reg.handlerFile];
    const src = fileName ? handlerSources[fileName] : undefined;
    if (!src) continue;

    // 仅提取 registerRoutes 方法体内的路由注册，避免误匹配其他函数中的注释或辅助代码
    const bodyMatch = src.match(/func\s+\([^)]+\)\s+registerRoutes\([^)]*\)\s*\{([\s\S]*?)^\}/m);
    if (!bodyMatch) continue;
    const body = bodyMatch[1];

    for (const rawLine of body.split('\n')) {
      const line = rawLine.trim();
      if (!line || line.startsWith('//')) continue;

      const direct = line.match(/^\w+\.(GET|POST|PUT|PATCH|DELETE)\("([^"]*)"/);
      if (direct) {
        const [, method, seg] = direct;
        addRoute(method, joinRoutePath(reg.prefix, seg), fileName);
        continue;
      }

      const crudMatch = line.match(/^registerRecordRoutes\(\w+,\s*"([^"]+)"/);
      if (crudMatch) {
        const base = joinRoutePath(reg.prefix, crudMatch[1]);
        addRoute('GET', base, fileName);
        addRoute('POST', base, fileName);
        addRoute('PUT', `${base}/:id`, fileName);
        addRoute('DELETE', `${base}/:id`, fileName);
      }
    }
  }

  return routes;
}

/**
 * 清除 TS/JS 注释但保留换行，跳过字符串与模板字面量，防止注释里的示例路径造成误命中。
 * @param {string} source
 * @returns {string}
 */
export function stripTsComments(source) {
  let out = '';
  let i = 0;
  const n = source.length;
  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      out += ch;
      i++;
      while (i < n) {
        const c = source[i];
        out += c;
        i++;
        if (c === '\\' && i < n) {
          out += source[i];
          i++;
          continue;
        }
        if (c === quote) break;
      }
      continue;
    }
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < n && source[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) {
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

/**
 * 在源码中查找指定函数调用（自动跳过可选的嵌套 TS 泛型参数 `<...>`），
 * 返回每次调用括号内的参数文本，避免正则无法匹配 `babyApiRequest<A<B<C>>>(...)` 等嵌套泛型。
 * @param {string} source
 * @param {string} fnName
 * @returns {string[]}
 */
function extractCallArgTexts(source, fnName) {
  /** @type {string[]} */
  const results = [];
  const fnRe = new RegExp(`\\b${fnName}\\b`, 'g');
  let match = fnRe.exec(source);

  while (match !== null) {
    let i = match.index + fnName.length;
    while (i < source.length && /\s/.test(source[i])) i++;

    // 跳过可选的嵌套泛型参数列表 <...>
    if (source[i] === '<') {
      let depth = 0;
      while (i < source.length) {
        if (source[i] === '<') depth++;
        else if (source[i] === '>') {
          depth--;
          if (depth === 0) {
            i++;
            break;
          }
        }
        i++;
      }
      while (i < source.length && /\s/.test(source[i])) i++;
    }

    if (source[i] === '(') {
      const start = i + 1;
      let parenDepth = 0;
      let quote = null;
      while (i < source.length) {
        const ch = source[i];
        if (quote) {
          if (ch === '\\') {
            i += 2;
            continue;
          }
          if (ch === quote) quote = null;
        } else if (ch === "'" || ch === '"' || ch === '`') {
          quote = ch;
        } else if (ch === '(') {
          parenDepth++;
        } else if (ch === ')') {
          parenDepth--;
          if (parenDepth === 0) {
            results.push(source.slice(start, i));
            break;
          }
        }
        i++;
      }
    }

    match = fnRe.exec(source);
  }

  return results;
}

/**
 * 从前端 src/lib/*.ts 源码提取所有归一化 API 调用签名（`METHOD /api/...`）。
 * 支持 apiRequest、babyApiRequest、buildBabyApiPath，以及 records.ts 中的四类动态分类展开与三元保存方法。
 * @param {Record<string, string>} libSources 文件名到源码的映射
 * @returns {Set<string>}
 */
export function parseFrontendApiCalls(libSources) {
  /** @type {Set<string>} */
  const calls = new Set();

  /** 根据路径模板是否含动态 `${...category}` 展开为具体路径列表。 */
  function expandCategoryPaths(rawPath) {
    if (/\$\{[^}]*category\}/.test(rawPath)) {
      return RECORD_CATEGORIES.map((cat) => rawPath.replace(/\$\{[^}]*category\}/g, cat));
    }
    return [rawPath];
  }

  for (const rawSrc of Object.values(libSources)) {
    const src = stripTsComments(rawSrc);

    // 1. 直接调用 apiRequest('/api/...') 或 apiRequest<T>(`/api/...`, { method: '...' })
    for (const argsText of extractCallArgTexts(src, 'apiRequest')) {
      const pathMatch = argsText.match(/^\s*(['"`])(\/api\/[^'"`]+)\1/);
      if (!pathMatch) continue;
      const methodMatch = argsText.match(/\bmethod\s*:\s*['"]([A-Z]+)['"]/);
      const method = methodMatch ? methodMatch[1] : 'GET';
      for (const expanded of expandCategoryPaths(pathMatch[2])) {
        calls.add(`${method} ${normalizeApiPath(expanded)}`);
      }
    }

    // 1b. 直接调用 apiFetchBlob('/api/...', { method: '...' })
    for (const argsText of extractCallArgTexts(src, 'apiFetchBlob')) {
      const pathMatch = argsText.match(/^\s*(['"`])(\/api\/[^'"`]+)\1/);
      if (!pathMatch) continue;
      const methodMatch = argsText.match(/\bmethod\s*:\s*['"]([A-Z]+)['"]/);
      const method = methodMatch ? methodMatch[1] : 'GET';
      calls.add(`${method} ${normalizeApiPath(pathMatch[2])}`);
    }

    // 2. 宝宝作用域调用 babyApiRequest<T>(babyId, '/...', { method: '...' })
    for (const argsText of extractCallArgTexts(src, 'babyApiRequest')) {
      const pathMatch = argsText.match(/^\s*[^,]+,\s*(['"`])(\/[^'"`]+)\1/);
      if (!pathMatch) continue;
      const methodMatch = argsText.match(/\bmethod\s*:\s*['"]([A-Z]+)['"]/);
      const method = methodMatch ? methodMatch[1] : 'GET';
      for (const expanded of expandCategoryPaths(pathMatch[2])) {
        calls.add(`${method} ${normalizeApiPath(`/api/babies/:param${expanded}`)}`);
      }
    }

    // 3. 宝宝作用域二进制下载或路径构造 buildBabyApiPath(babyId, '/...')（默认 GET）
    for (const argsText of extractCallArgTexts(src, 'buildBabyApiPath')) {
      const pathMatch = argsText.match(/^\s*[^,]+,\s*(['"`])(\/[^'"`]+)\1/);
      if (!pathMatch) continue;
      for (const expanded of expandCategoryPaths(pathMatch[2])) {
        calls.add(`GET ${normalizeApiPath(`/api/babies/:param${expanded}`)}`);
      }
    }

    // 4. saveRecord 类型的动态三元路径与方法（如 req.id !== undefined ? 'PUT' : 'POST'）
    if (src.includes('saveRecord') && /req\.id\s*!==\s*undefined\s*\?\s*'PUT'\s*:\s*'POST'/.test(src)) {
      for (const cat of RECORD_CATEGORIES) {
        calls.add(`POST /api/babies/:param/records/${cat}`);
        calls.add(`PUT /api/babies/:param/records/${cat}/:param`);
      }
    }
  }

  return calls;
}

/**
 * 解析 Go 源码中全部导出结构体字段的 json 标签（排除 `json:"-"` 及纯请求入参结构体）。
 * @param {string} pkgName
 * @param {string} goSource
 * @returns {Array<{ key: string, pkg: string, structName: string, jsonField: string }>}
 */
export function parseGoResponseJsonFields(pkgName, goSource) {
  /** @type {Array<{ key: string, pkg: string, structName: string, jsonField: string }>} */
  const fields = [];
  const lines = goSource.split('\n');
  let currentStruct = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!currentStruct) {
      const start = line.match(/^type\s+([A-Z]\w*)(?:\[[^\]]+\])?\s+struct\s*\{/);
      if (start) {
        currentStruct = start[1];
      }
      continue;
    }

    if (line === '}') {
      currentStruct = null;
      continue;
    }

    if (REQUEST_ONLY_STRUCT_RE.test(currentStruct)) continue;
    if (!line || line.startsWith('//')) continue;

    const tagMatch = line.match(/`[^`]*json:"([^"]+)"[^`]*`/);
    if (!tagMatch) continue;
    const jsonName = tagMatch[1].split(',')[0];
    if (!jsonName || jsonName === '-') continue;

    fields.push({
      key: `${pkgName}.${currentStruct}.${jsonName}`,
      pkg: pkgName,
      structName: currentStruct,
      jsonField: jsonName,
    });
  }

  return fields;
}

/**
 * 粗粒度剔除前端 TS/TSX 文件中的 interface / type 顶层声明块，保留运行时可执行代码文本，
 * 用于判断 JSON 字段是否仅存在于类型声明而从未在运行期被读取或组装。
 * @param {string} source
 * @returns {string}
 */
export function stripTopLevelTypeBlocks(source) {
  const clean = stripTsComments(source);
  const lines = clean.split('\n');
  /** @type {string[]} */
  const kept = [];
  let braceDepth = 0;
  let skippingBlock = false;

  for (const line of lines) {
    if (!skippingBlock) {
      if (/^\s*(?:export\s+)?interface\s+\w+/.test(line)) {
        const opens = (line.match(/\{/g) ?? []).length;
        const closes = (line.match(/\}/g) ?? []).length;
        braceDepth = opens - closes;
        if (braceDepth > 0) skippingBlock = true;
        continue;
      }
      if (/^\s*(?:export\s+)?type\s+\w+\s*=/.test(line)) {
        const opens = (line.match(/\{/g) ?? []).length;
        const closes = (line.match(/\}/g) ?? []).length;
        braceDepth = opens - closes;
        if (braceDepth > 0) skippingBlock = true;
        continue;
      }
      kept.push(line);
      continue;
    }

    const opens = (line.match(/\{/g) ?? []).length;
    const closes = (line.match(/\}/g) ?? []).length;
    braceDepth += opens - closes;
    if (braceDepth <= 0) {
      skippingBlock = false;
      braceDepth = 0;
    }
  }

  return kept.join('\n');
}

/**
 * 按前端运行时源码分类后端响应字段的消费状态，并标出被同名字段全局词法扫描遮蔽的白名单条目。
 * @param {Array<{ key: string, pkg: string, structName: string, jsonField: string }>} goFields
 * @param {string} runtimeCorpus
 * @param {Map<string, string>} reservedMap
 */
export function classifyResponseFields(goFields, runtimeCorpus, reservedMap = OPENSPEC_RESERVED_FIELDS) {
  /** @type {Array<{ key: string, reason: string }>} */
  const reservedFields = [];
  /** @type {Array<{ key: string, jsonField: string, reason: string }>} */
  const maskedReservedFields = [];
  /** @type {Array<{ key: string, jsonField: string }>} */
  const unreferencedFields = [];
  /** @type {Set<string>} */
  const seenKeys = new Set();

  for (const field of goFields) {
    if (seenKeys.has(field.key)) continue;
    seenKeys.add(field.key);

    const tokenRe = new RegExp(`\\b${field.jsonField}\\b`);
    const reservedReason = reservedMap.get(field.key);
    if (tokenRe.test(runtimeCorpus)) {
      if (reservedReason) {
        maskedReservedFields.push({ key: field.key, jsonField: field.jsonField, reason: reservedReason });
      }
      continue;
    }

    if (reservedReason) {
      reservedFields.push({ key: field.key, reason: reservedReason });
    } else {
      unreferencedFields.push({ key: field.key, jsonField: field.jsonField });
    }
  }

  return {
    goFieldCount: seenKeys.size,
    reservedFields,
    maskedReservedFields,
    unreferencedFields,
  };
}

/**
 * 按调用方作用域核查 `src/lib/*.ts` 中各 `*Response` 接口声明的顶层响应字段，
 * 拦截被其他接口同名字段全局词法命中遮蔽的未消费字段（如两处接口共用 start_date 但仅一处消费）。
 * @param {Array<{ path: string, raw: string, runtime: string }>} srcFiles
 * @param {Set<string>} [exemptFields]
 */
export function auditScopedFrontendResponses(srcFiles, exemptFields = new Set()) {
  /** @type {Array<{ libFile: string, fnName: string, ifaceName: string, field: string }>} */
  const unconsumed = [];
  const seen = new Set();

  for (const file of srcFiles) {
    const normalizedPath = file.path.split(path.sep).join('/');
    if (!normalizedPath.includes('src/lib/')) continue;

    // 1. 提取该文件内声明的全部顶层 `*Response` 接口及其蛇形字段名。
    /** @type {Map<string, string[]>} */
    const responseIfaces = new Map();
    const ifaceRe = /(?:export\s+)?interface\s+(\w+Response)\s*\{([\s\S]*?)\n\}/g;
    for (const match of file.raw.matchAll(ifaceRe)) {
      const ifaceName = match[1];
      /** @type {string[]} */
      const fields = [];
      for (const rawLine of (match[2] ?? '').split('\n')) {
        const line = rawLine.trim();
        if (!line || line.startsWith('//') || line.startsWith('/*') || line.startsWith('*')) continue;
        const fm = line.match(/^(?:readonly\s+)?([a-z][a-z0-9_]*)\??\s*:/);
        if (fm) fields.push(fm[1]);
      }
      if (fields.length > 0) responseIfaces.set(ifaceName, fields);
    }
    if (responseIfaces.size === 0) continue;

    // 2. 用括号平衡扫描定位每个导出函数体（兼容多行参数列表与泛型返回声明）。
    const exportFnRe = /export\s+(?:async\s+)?function\s+(\w+)\s*\(/g;
    for (const fnMatch of file.raw.matchAll(exportFnRe)) {
      const fnName = fnMatch[1];
      const startIdx = fnMatch.index ?? 0;
      const bodyOpenIdx = file.raw.indexOf('{', startIdx);
      if (bodyOpenIdx < 0) continue;
      let depth = 0;
      let endIdx = bodyOpenIdx;
      for (let i = bodyOpenIdx; i < file.raw.length; i++) {
        const ch = file.raw[i];
        if (ch === '{') depth++;
        else if (ch === '}') {
          depth--;
          if (depth === 0) {
            endIdx = i;
            break;
          }
        }
      }
      const fnSource = file.raw.slice(startIdx, endIdx + 1);

      for (const [ifaceName, fields] of responseIfaces) {
        if (!new RegExp(`\\b${ifaceName}\\b`).test(fnSource)) continue;
        const fnRe = new RegExp(`\\b${fnName}\\b`);
        const ifaceRefRe = new RegExp(`\\b${ifaceName}\\b`);
        const consumerCorpus = srcFiles
          .filter((f) => f.path === file.path || fnRe.test(f.runtime) || ifaceRefRe.test(f.raw))
          .map((f) => f.runtime)
          .join('\n');

        for (const field of fields) {
          const exemptKey = `${ifaceName}.${field}`;
          if (exemptFields.has(exemptKey)) continue;
          const propRe = new RegExp(`(?:\\.|\\?\\.|\\{|,)\\s*${field}\\b`);
          if (!propRe.test(consumerCorpus)) {
            const dedupKey = `${normalizedPath}:${ifaceName}.${field}`;
            if (seen.has(dedupKey)) continue;
            seen.add(dedupKey);
            unconsumed.push({ libFile: normalizedPath, fnName, ifaceName, field });
          }
        }
      }
    }
  }

  return unconsumed;
}

/**
 * 执行全仓只读契约审计并返回结构化结果。
 */
function runAudit() {
  const httpapiDir = path.join(repoRoot, 'backend', 'internal', 'httpapi');
  const routerSource = fs.readFileSync(path.join(httpapiDir, 'router.go'), 'utf8');
  /** @type {Record<string, string>} */
  const handlerSources = {};
  for (const file of walkFiles(httpapiDir, (p) => p.endsWith('_handler.go'))) {
    handlerSources[path.basename(file)] = fs.readFileSync(file, 'utf8');
  }
  const backendRoutes = parseBackendRoutes(routerSource, handlerSources);

  const libDir = path.join(repoRoot, 'src', 'lib');
  /** @type {Record<string, string>} */
  const libSources = {};
  for (const file of walkFiles(libDir, (p) => /\.(ts|tsx)$/.test(p))) {
    libSources[path.basename(file)] = fs.readFileSync(file, 'utf8');
  }
  const frontendCalls = parseFrontendApiCalls(libSources);

  const unusedEndpoints = backendRoutes.filter(
    (route) => !frontendCalls.has(route.normalized) && !COMPATIBILITY_ENDPOINTS.has(route.normalized),
  );

  // 自动发现 Go 领域包并扫描响应结构体字段
  const domainPkgs = discoverDomainPackages(path.join(repoRoot, 'backend', 'internal'));
  /** @type {Array<{ key: string, pkg: string, structName: string, jsonField: string }>} */
  const goFields = [];
  for (const pkg of domainPkgs) {
    const pkgDir = path.join(repoRoot, 'backend', 'internal', pkg);
    for (const file of walkFiles(pkgDir, (p) => p.endsWith('.go') && !p.endsWith('_test.go'))) {
      goFields.push(...parseGoResponseJsonFields(pkg, fs.readFileSync(file, 'utf8')));
    }
  }

  // 合并全部前端运行时源码文本用于字段消费检索，并保留单文件切分供作用域审计使用
  const srcDir = path.join(repoRoot, 'src');
  const srcFiles = walkFiles(srcDir, (p) => /\.(ts|tsx)$/.test(p) && !p.endsWith('routeTree.gen.ts')).map((file) => {
    const raw = fs.readFileSync(file, 'utf8');
    return { path: file, raw, runtime: stripTopLevelTypeBlocks(raw) };
  });
  const runtimeCorpus = srcFiles.map((f) => f.runtime).join('\n');

  const fieldStats = classifyResponseFields(goFields, runtimeCorpus);
  const scopedUnconsumedFields = auditScopedFrontendResponses(srcFiles);

  return {
    backendRoutes,
    frontendCalls,
    unusedEndpoints,
    scopedUnconsumedFields,
    ...fieldStats,
  };
}

/** 纯内存解析器自检（零磁盘 IO），防止路由/字段解析逻辑退化。 */
function runSelfTest() {
  assert.equal(
    normalizeApiPath(`/api/babies/\${babyId}/vaccines/:id?tz=Asia/Shanghai`),
    '/api/babies/:param/vaccines/:param',
  );

  const sampleRouter = `
    api := r.Group("/api")
    authGroup := api.Group("/auth")
    authGroup.POST("/login", authH.login)
    ready := api.Group("")
    babyGroup := ready.Group("/babies/:babyId")
    recH := newRecordsHandler(store, logger)
    recH.registerRoutes(babyGroup.Group("/records"))
  `;
  const sampleRecordsHandler = `
func (h *recordsHandler) registerRoutes(group *gin.RouterGroup) {
	group.GET("/defaults", h.getDefaults)
	registerRecordRoutes(group, "/feeding", h, recordCRUD[a, b, c]{})
}
`;
  const routes = parseBackendRoutes(sampleRouter, { 'records_handler.go': sampleRecordsHandler });
  const normalized = new Set(routes.map((r) => r.normalized));
  assert.ok(normalized.has('POST /api/auth/login'));
  assert.ok(normalized.has('GET /api/babies/:param/records/defaults'));
  assert.ok(normalized.has('PUT /api/babies/:param/records/feeding/:param'));
  assert.ok(normalized.has('DELETE /api/babies/:param/records/feeding/:param'));

  const calls = parseFrontendApiCalls({
    'auth.ts': `apiRequest('/api/auth/login', { method: 'POST' });`,
    'backup-import.ts': `apiFetchBlob('/api/admin/backups/download', { method: 'POST' });`,
    'records.ts': `
      babyApiRequest<ListResult<RecordOf<C>, DailySummaryOf<C>>>(babyId, \`/records/\${category}\`, { tz: true });
      babyApiRequest(babyId, '/records/defaults', { signal });
      babyApiRequest(babyId, \`/records/\${category}/\${id}\`, { method: 'DELETE' });
    `,
  });
  assert.ok(calls.has('POST /api/auth/login'));
  assert.ok(calls.has('POST /api/admin/backups/download'));
  assert.ok(calls.has('GET /api/babies/:param/records/feeding'));
  assert.ok(calls.has('GET /api/babies/:param/records/defaults'));
  assert.ok(calls.has('DELETE /api/babies/:param/records/feeding/:param'));

  const goFields = parseGoResponseJsonFields(
    'baby',
    `
type Profile struct {
	ID int64 \`json:"id"\`
	CreatedAt string \`json:"created_at"\`
	Internal string \`json:"-"\`
}
type ProfileInput struct {
	Name string \`json:"name"\`
}
`,
  );
  assert.deepEqual(
    goFields.map((f) => f.key),
    ['baby.Profile.id', 'baby.Profile.created_at'],
  );

  const stripped = stripTopLevelTypeBlocks(`
export interface Demo {
  only_in_type: string;
}
export function useDemo(d: Demo) {
  return d.used_at_runtime;
}
`);
  assert.ok(!stripped.includes('only_in_type'));
  assert.ok(stripped.includes('used_at_runtime'));

  const classified = classifyResponseFields(
    [
      { key: 'baby.Profile.created_at', pkg: 'baby', structName: 'Profile', jsonField: 'created_at' },
      { key: 'dashboard.Summary.care_days', pkg: 'dashboard', structName: 'Summary', jsonField: 'care_days' },
      { key: 'baby.Profile.dead_field', pkg: 'baby', structName: 'Profile', jsonField: 'dead_field' },
    ],
    'const x = admin.created_at;',
    new Map([
      ['baby.Profile.created_at', 'spec-a'],
      ['dashboard.Summary.care_days', 'spec-b'],
    ]),
  );
  assert.deepEqual(
    classified.maskedReservedFields.map((f) => f.key),
    ['baby.Profile.created_at'],
  );
  assert.deepEqual(
    classified.reservedFields.map((f) => f.key),
    ['dashboard.Summary.care_days'],
  );
  assert.deepEqual(
    classified.unreferencedFields.map((f) => f.key),
    ['baby.Profile.dead_field'],
  );

  // 作用域审计自检：两个接口均声明 start_date 时，仅一处消费须精准揪出另一处的未消费字段，同时放行透传类型给子组件消费的场景。
  const scopedLibRaw = `
interface MainResponse {
  start_date: string;
  items: string[];
}
interface CalendarResponse {
  start_date: string;
  dates: string[];
}
export function useMainQuery() {
  return fetch<MainResponse>('/main');
}
export function useCalendarQuery() {
  return fetch<CalendarResponse>('/cal');
}
`;
  const scopedMainPage = `const q = useMainQuery(); console.log(q.data.start_date, q.data.items);`;
  const scopedCalWidget = `const c = useCalendarQuery(); console.log(c.data.dates);`;
  const scopedRes = auditScopedFrontendResponses([
    { path: 'src/lib/demo.ts', raw: scopedLibRaw, runtime: stripTopLevelTypeBlocks(scopedLibRaw) },
    { path: 'src/routes/demo.tsx', raw: scopedMainPage, runtime: scopedMainPage },
    { path: 'src/components/cal.tsx', raw: scopedCalWidget, runtime: scopedCalWidget },
  ]);
  assert.deepEqual(
    scopedRes.map((r) => `${r.ifaceName}.${r.field}`),
    ['CalendarResponse.start_date'],
  );
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  let runSelfTestFlag = false;
  let strict = false;
  for (const arg of process.argv.slice(2)) {
    if (arg === '--self-test') {
      runSelfTestFlag = true;
    } else if (arg === '--strict') {
      strict = true;
    } else {
      console.error(`未知参数：${arg}（仅支持 --self-test 或 --strict）`);
      process.exit(1);
    }
  }

  if (runSelfTestFlag) {
    runSelfTest();
    console.log('audit-api-contract: self-test passed');
    process.exit(0);
  }

  const result = runAudit();

  console.log(`=== 前后端 API 契约只读审计 ===`);
  console.log(`后端注册接口总数: ${result.backendRoutes.length}`);
  console.log(`前端识别调用签名: ${result.frontendCalls.size}`);
  console.log(`未被引用的后端接口: ${result.unusedEndpoints.length}`);
  for (const ep of result.unusedEndpoints) {
    console.log(`  [未引用接口] ${ep.method} ${ep.path} (${ep.source})`);
  }

  console.log(`后端响应结构体字段总数: ${result.goFieldCount}`);
  console.log(`OpenSpec 契约保留字段（前端暂仅类型声明）: ${result.reservedFields.length}`);
  for (const item of result.reservedFields) {
    console.log(`  [契约保留] ${item.key} — ${item.reason}`);
  }
  if (result.maskedReservedFields.length > 0) {
    console.log(`被同名字段全局词法命中遮蔽的契约保留字段: ${result.maskedReservedFields.length}`);
    for (const item of result.maskedReservedFields) {
      console.log(
        `  [同名遮蔽] ${item.key} — 存在同名 "${item.jsonField}" 消费，修改时须按结构体人工核对（${item.reason}）`,
      );
    }
  }
  console.log(`未豁免的未消费响应字段: ${result.unreferencedFields.length}`);
  for (const item of result.unreferencedFields) {
    console.log(`  [待核对字段] ${item.key}`);
  }
  if (result.scopedUnconsumedFields.length > 0) {
    console.log(`按调用方作用域检出的未消费顶层响应字段: ${result.scopedUnconsumedFields.length}`);
    for (const item of result.scopedUnconsumedFields) {
      console.log(`  [作用域未消费] ${item.ifaceName}.${item.field} (${item.libFile} via ${item.fnName})`);
    }
  }

  if (
    strict &&
    (result.unusedEndpoints.length > 0 ||
      result.unreferencedFields.length > 0 ||
      result.scopedUnconsumedFields.length > 0)
  ) {
    process.exit(1);
  }
}
