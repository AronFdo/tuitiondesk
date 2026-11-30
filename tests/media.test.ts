import { describe, expect, it } from "vitest";
import { logoUrl, photoUrl, photoUrls } from "../lib/media";

describe("photoUrl", () => {
  it("serves the storage path from the photo route", () => {
    expect(photoUrl("inst/student/abc.jpg")).toBe("/media/photos/inst/student/abc.jpg");
  });

  it("encodes each segment but keeps the slashes", () => {
    expect(photoUrl("a b/c#d.png")).toBe("/media/photos/a%20b/c%23d.png");
  });

  it("maps paths to links and skips students without a photo", () => {
    const urls = photoUrls(["x/y/1.jpg", null, "x/y/1.jpg"]);
    expect([...urls]).toEqual([["x/y/1.jpg", "/media/photos/x/y/1.jpg"]]);
  });
});

describe("logoUrl", () => {
  it("is null without a logo", () => {
    expect(logoUrl({ logo_path: null, updated_at: "2026-12-01T00:00:00Z" })).toBeNull();
  });

  it("changes when the institute is updated", () => {
    const before = logoUrl({ logo_path: "inst/logo", updated_at: "2026-12-01T00:00:00Z" });
    const after = logoUrl({ logo_path: "inst/logo", updated_at: "2026-12-02T00:00:00Z" });
    expect(before).toBe("/media/logo/inst/logo?v=2026-12-01T00%3A00%3A00Z");
    expect(after).not.toBe(before);
  });
});
