import { describe, expect, it } from "vitest";
import { classesOnDay, weekdayOf } from "../lib/attendance-desk";

const course = (id: string, name: string, scheduleText: string | null) => ({ id, name, scheduleText });

describe("weekdayOf", () => {
  it("names the day of an ISO date", () => {
    expect(weekdayOf("2026-12-23")).toBe("Wednesday");
    expect(weekdayOf("2026-12-26")).toBe("Saturday");
  });
});

describe("classesOnDay", () => {
  const classes = [
    course("art", "Art", "Wednesday 4.00pm"),
    course("eng", "English", "Wednesday 2.00pm"),
    course("sat", "Saturday Maths", "Saturday 8.00am"),
    course("loose", "Loose", null),
    course("bio", "Biology", "Wednesday 4.00pm"),
  ];

  it("keeps today's classes, earliest first, same times by name", () => {
    expect(classesOnDay(classes, "2026-12-23", new Set()).map((c) => c.id)).toEqual(["eng", "art", "bio"]);
  });

  it("adds a class that already has attendance today, untimed ones last", () => {
    expect(classesOnDay(classes, "2026-12-23", new Set(["loose", "sat"])).map((c) => c.id)).toEqual([
      "sat",
      "eng",
      "art",
      "bio",
      "loose",
    ]);
  });
});
