/** 统一的接口请求异常，携带 HTTP 状态码（网络中断时为 0）、可选错误码、原始响应载荷与面向用户的中文提示 */
export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly payload?: unknown;

  constructor(status: number, message: string, code?: string, payload?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.payload = payload;
  }
}

let unauthorizedHandler: (() => void) | null = null;
let passwordChangeRequiredHandler: (() => void) | null = null;
let babyAccessHandler: ((babyId: number, lost: boolean) => void) | null = null;

/** 权限变化交由顶层布局清除对应宝宝缓存，避免请求层反向依赖状态管理。 */
export function setBabyAccessHandler(handler: ((babyId: number, lost: boolean) => void) | null) {
  babyAccessHandler = handler;
}

/** 注册全局 401 未认证回调（用于业务接口会话过期时清理登录态并跳回登录页）。 */
export function setUnauthorizedHandler(handler: (() => void) | null) {
  unauthorizedHandler = handler;
}

/** 注册全局 403 PASSWORD_CHANGE_REQUIRED 回调（用于强制改密状态变更时刷新会话并触发改密门禁）。 */
export function setPasswordChangeRequiredHandler(handler: (() => void) | null) {
  passwordChangeRequiredHandler = handler;
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
}

function throwHttpError(response: Response, url: string, data: unknown, fallbackMessage: string): never {
  const errorCode =
    data && typeof data === 'object' && 'code' in data && typeof data.code === 'string' ? data.code : undefined;
  const babyMatch = /^\/api\/babies\/(\d+)(?:\/|\?|$)/.exec(url);
  if (babyMatch && (errorCode === 'BABY_ACCESS_LOST' || errorCode === 'BABY_READ_ONLY'))
    babyAccessHandler?.(Number(babyMatch[1]), errorCode === 'BABY_ACCESS_LOST');
  // 登录接口 401 与改密接口当前密码错误（INVALID_CREDENTIALS）由表单本地展示；
  // 其余业务接口或改密接口会话失效的 401 统一触发全局退登清态。
  const isLocalCredentialError =
    url.startsWith('/api/auth/') && (url !== '/api/auth/change-password' || errorCode === 'INVALID_CREDENTIALS');
  if (response.status === 401 && !isLocalCredentialError) {
    unauthorizedHandler?.();
  } else if (response.status === 403 && errorCode === 'PASSWORD_CHANGE_REQUIRED') {
    passwordChangeRequiredHandler?.();
  }
  const errorMessage =
    data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
      ? data.error
      : fallbackMessage;
  throw new ApiError(response.status, errorMessage, errorCode, data);
}

/** 统一封装后端 JSON 接口请求，处理取消透传、非认证接口 401 全局清态以及中文错误提取。 */
export async function apiRequest<T>(url: string, options: RequestOptions = {}): Promise<T> {
  const { method = 'GET', body, signal } = options;
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (error) {
    // 主动取消的请求须原样抛出 AbortError，供 TanStack Query / AbortController 静默忽略而非提示网络错误。
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw error;
    }
    throw new ApiError(0, '暂时无法连接服务，请稍后重试。');
  }

  let data: unknown = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (!response.ok) {
    throwHttpError(response, url, data, '操作未完成，请稍后重试。');
  }

  return data as T;
}

interface FetchBlobOptions {
  method?: 'GET' | 'POST';
  signal?: AbortSignal;
}

/** 发起受鉴权二进制文件下载请求，复用全局 401 / 403 会话回调与统一中文错误提取。 */
export async function apiFetchBlob(
  url: string,
  optionsOrSignal?: AbortSignal | FetchBlobOptions,
): Promise<{ blob: Blob; contentDisposition: string | null }> {
  const isAbortSignal = optionsOrSignal instanceof AbortSignal;
  const method = isAbortSignal ? 'GET' : (optionsOrSignal?.method ?? 'GET');
  const signal = isAbortSignal ? optionsOrSignal : optionsOrSignal?.signal;
  let response: Response;
  try {
    response = await fetch(url, { method, credentials: 'include', signal });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw error;
    }
    throw new ApiError(0, '暂时无法连接服务，请稍后重试。');
  }

  if (!response.ok) {
    let data: unknown = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    throwHttpError(response, url, data, '导出失败，请稍后重试。');
  }

  return {
    blob: await response.blob(),
    contentDisposition: response.headers.get('Content-Disposition'),
  };
}

/** 从 Content-Disposition 响应头解析下载文件名（优先 UTF-8 filename*），缺失或异常时回退默认值。 */
export function parseDownloadFilename(contentDisposition: string | null, fallback: string): string {
  if (!contentDisposition) return fallback;
  const utf8Match = contentDisposition.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1].trim());
    } catch {
      // 解码失败时回退到 ASCII filename
    }
  }
  const asciiMatch = contentDisposition.match(/filename="([^"]+)"/i);
  return asciiMatch?.[1]?.trim() || fallback;
}

/** 通过临时 ObjectURL 触发浏览器下载二进制文件并立即释放内存引用。 */
export function triggerBlobDownload(blob: Blob, filename: string): void {
  const blobUrl = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}
