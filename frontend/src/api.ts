export class ApiError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

export async function apiFetch<T = any>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers || {})
  if (init?.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }
  const resp = await fetch(path, {
    ...init,
    headers,
    credentials: 'include',
  })
  if (!resp.ok) {
    let msg = `HTTP Error ${resp.status}`
    try {
      const data = await resp.json()
      if (data?.detail) {
        msg = typeof data.detail === 'string' ? data.detail : JSON.stringify(data.detail)
      }
    } catch {
      // ignore
    }
    throw new ApiError(msg, resp.status)
  }
  const ct = resp.headers.get('content-type') || ''
  if (ct.includes('application/json')) {
    return (await resp.json()) as T
  }
  return (await resp.text()) as unknown as T
}

export async function apiFetchBytes(path: string): Promise<{ bytes: Uint8Array; md5?: string }> {
  const resp = await fetch(path, { credentials: 'include' })
  if (!resp.ok) {
    let msg = `HTTP Error ${resp.status}`
    try {
      const data = await resp.json()
      if (data?.detail) msg = data.detail
    } catch {
      // ignore
    }
    throw new ApiError(msg, resp.status)
  }
  const buf = await resp.arrayBuffer()
  return {
    bytes: new Uint8Array(buf),
    md5: resp.headers.get('X-File-MD5') || undefined,
  }
}

export function formatBytes(bytes: number): string {
  const abs = Math.abs(bytes)
  const sign = bytes < 0 ? '-' : ''
  if (abs >= 1024 * 1024) return `${sign}${(abs / (1024 * 1024)).toFixed(2)} MB`
  if (abs >= 1024) return `${sign}${(abs / 1024).toFixed(1)} KB`
  return `${sign}${abs} B`
}

export function formatTime(sec: number): string {
  const s = Math.max(0, sec)
  const m = Math.floor(s / 60)
  const rem = s - m * 60
  return `${m}:${rem < 10 ? '0' : ''}${rem.toFixed(1)}`
}
