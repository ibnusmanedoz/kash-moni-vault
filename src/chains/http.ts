export async function getJson<T>(url: string, init?: RequestInit, timeoutMs = 15000): Promise<T> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
    const text = await res.text();
    if (!res.ok) throw new Error(`Network error ${res.status}: ${text.slice(0, 200)}`);
    return (text ? JSON.parse(text) : null) as T;
  } catch (e: any) {
    if (e?.name === 'AbortError') throw new Error('Network request timed out');
    throw e;
  } finally {
    clearTimeout(t);
  }
}

export async function getText(url: string, init?: RequestInit, timeoutMs = 15000): Promise<string> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
    const text = await res.text();
    if (!res.ok) throw new Error(`Network error ${res.status}: ${text.slice(0, 200)}`);
    return text;
  } finally {
    clearTimeout(t);
  }
}
