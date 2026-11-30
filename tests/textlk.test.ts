import { describe, expect, it } from "vitest";
import { readTextlkResponse, sendTextlk, TEXTLK_SEND_URL } from "../lib/sms/textlk";

describe("readTextlkResponse", () => {
  it("accepts both success shapes in the Text.lk docs", () => {
    expect(readTextlkResponse(200, JSON.stringify({ status: "success", data: { uid: "abc" } }))).toEqual({ ok: true, uid: "abc" });
    expect(readTextlkResponse(200, JSON.stringify({ status: true, data: { sms_id: "x1" } }))).toEqual({ ok: true, uid: "x1" });
  });

  it("reports errors with their message", () => {
    expect(readTextlkResponse(200, JSON.stringify({ status: "error", message: "Invalid sender" }))).toEqual({
      ok: false,
      error: "HTTP 200: Invalid sender",
    });
    expect(readTextlkResponse(401, JSON.stringify({ status: false, message: "Unauthenticated." }))).toEqual({
      ok: false,
      error: "HTTP 401: Unauthenticated.",
    });
    expect(readTextlkResponse(502, "<html>Bad gateway</html>")).toEqual({ ok: false, error: "HTTP 502: <html>Bad gateway</html>" });
  });
});

describe("sendTextlk", () => {
  it("posts a plain SMS with a bearer token", async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    const fakeFetch = (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return new Response(JSON.stringify({ status: "success", data: { uid: "u1" } }), { status: 200 });
    }) as unknown as typeof fetch;

    const result = await sendTextlk(
      { token: "tok", senderId: "BrightMinds", recipient: "94771234567", message: "Hello" },
      fakeFetch,
    );
    expect(result).toEqual({ ok: true, uid: "u1" });
    expect(seen!.url).toBe(TEXTLK_SEND_URL);
    expect((seen!.init.headers as Record<string, string>).Authorization).toBe("Bearer tok");
    expect(JSON.parse(String(seen!.init.body))).toEqual({
      recipient: "94771234567",
      sender_id: "BrightMinds",
      type: "plain",
      message: "Hello",
    });
  });

  it("turns a network failure into an error result", async () => {
    const failing = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    expect(await sendTextlk({ token: "t", senderId: "S", recipient: "94", message: "m" }, failing)).toEqual({
      ok: false,
      error: "network: offline",
    });
  });
});
