export interface Job { id: string; status: string; action: string; log: string; exit_code: number | null; pipeline_name?: string }

export async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  let response: Response;
  try { response = await fetch(`/api/${path}`, { method, headers: body === undefined ? undefined : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }); }
  catch { throw new Error('Start the local companion with: python -m companion.server'); }
  let data;
  try { data = await response.json(); } catch { throw new Error('The local companion is unavailable. Run: python -m companion.server'); }
  if (!response.ok) throw new Error(data.error || 'The companion request failed');
  return data as T;
}
