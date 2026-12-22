export type FeedbackStatus = { kind: 'enabled'; issue: number } | { kind: 'signed-out' } | { kind: 'disabled' };
export type FeedbackPayload = { note: string; page: string; viewport: { width: number; height: number }; theme: 'light' | 'dark' };
export type SendResult = { ok: true; url: string | null } | { ok: false; message: string };

const URL = '/api/ui-feedback';

/** Resolves the caller's access; rejects on a network failure or an unexpected status. */
export async function getFeedbackStatus(): Promise<FeedbackStatus> {
  const res = await fetch(URL, { credentials: 'include' });
  if (res.status === 401) return { kind: 'signed-out' };
  if (res.status === 404) return { kind: 'disabled' };
  if (!res.ok) throw new Error(`status ${res.status}`);
  const body = (await res.json()) as { issue?: number };
  return { kind: 'enabled', issue: body.issue ?? 0 };
}

/** Never rejects: failures come back as a message to show inline. */
export async function sendFeedback(payload: FeedbackPayload): Promise<SendResult> {
  const generic = 'Could not send feedback. Try again.';
  try {
    const res = await fetch(URL, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const body = (await res.json().catch(() => ({}))) as { url?: string | null; message?: string };
    if (res.status === 201) return { ok: true, url: body.url ?? null };
    return { ok: false, message: body.message || generic };
  } catch {
    return { ok: false, message: generic };
  }
}
