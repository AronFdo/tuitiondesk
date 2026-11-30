// Text.lk SMS gateway, v3 REST API (https://text.lk/docs/send-sms/).
// The docs show two different response shapes ("status": "success" with
// data.uid, and "status": true with data.sms_id), so both are accepted.

export const TEXTLK_SEND_URL = "https://app.text.lk/api/v3/sms/send";

export type TextlkResult = { ok: true; uid: string | null } | { ok: false; error: string };

export async function sendTextlk(
  input: { token: string; senderId: string; recipient: string; message: string },
  fetchImpl: typeof fetch = fetch,
): Promise<TextlkResult> {
  let response: Response;
  try {
    response = await fetchImpl(TEXTLK_SEND_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${input.token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        recipient: input.recipient,
        sender_id: input.senderId,
        type: "plain",
        message: input.message,
      }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    return { ok: false, error: `network: ${error instanceof Error ? error.message : String(error)}`.slice(0, 300) };
  }
  return readTextlkResponse(response.status, await response.text().catch(() => ""));
}

export function readTextlkResponse(httpStatus: number, raw: string): TextlkResult {
  let json: unknown = null;
  try {
    json = JSON.parse(raw);
  } catch {
    // Not JSON: reported below with the HTTP status.
  }
  const body = json && typeof json === "object" && !Array.isArray(json) ? (json as Record<string, unknown>) : null;
  const succeeded = body?.status === "success" || body?.status === true;
  if (httpStatus >= 200 && httpStatus < 300 && succeeded) {
    const data = body?.data && typeof body.data === "object" ? (body.data as Record<string, unknown>) : {};
    const uid = typeof data.uid === "string" ? data.uid : typeof data.sms_id === "string" ? data.sms_id : null;
    return { ok: true, uid };
  }
  const message = typeof body?.message === "string" ? body.message : raw.slice(0, 120) || "no response body";
  return { ok: false, error: `HTTP ${httpStatus}: ${message}`.slice(0, 300) };
}
