import { describe, expect, it } from "vitest";
import { calendarBoundary, commonFilters, listFilters, todayRedirect, rangeError } from "./task-filters";
import type { TaskSummary } from "../../lib/types";
const summary: TaskSummary = { server_now: "2026-11-16T09:00:00Z", timezone: "Europe/Moscow", day_start: "2026-11-15T21:00:00Z", day_end: "2026-11-16T21:00:00Z", counts: { all: 30, today: 2, overdue: 1, upcoming: 3, undated: 24 } };
describe("task screen filters", () => {
  it("shares category OR, reminders and description search across statuses without limiting period counts", () => {
    const params = new URLSearchParams("categories=2,4&uncategorized=true&reminders=true&search=description&period=today&offset=20");
    expect(Object.fromEntries(commonFilters(params))).toEqual({ category_ids: "2,4", include_uncategorized: "true", has_reminders: "true", search: "description" });
    expect(Object.fromEntries(listFilters(params, summary))).toMatchObject({ deadline_from: summary.day_start, deadline_before: summary.day_end, category_ids: "2,4" });
  });
  it("uses server calendar boundaries rather than now for overdue, today and upcoming", () => {
    expect(listFilters(new URLSearchParams("period=overdue"), summary).get("deadline_before")).toBe(summary.day_start);
    expect(listFilters(new URLSearchParams("period=upcoming"), summary).get("deadline_from")).toBe(summary.day_end);
    expect(listFilters(new URLSearchParams("period=undated"), summary).get("has_deadline")).toBe("false");
  });
  it("converts an inclusive profile calendar range across DST, replacing a quick period", () => {
    const params = new URLSearchParams("period=today&from=2026-03-29&through=2026-03-29");
    const filters = listFilters(params, { ...summary, timezone: "Europe/Berlin" });
    expect(filters.get("deadline_from")).toBe("2026-03-28T23:00:00.000Z");
    expect(filters.get("deadline_before")).toBe("2026-03-29T22:00:00.000Z");
    expect(calendarBoundary("2026-10-25", "Europe/Berlin", true)).toBe("2026-10-25T23:00:00.000Z");
  });
  it("redirects legacy links while retaining creation, category, search, pick and completed intent", () => {
    const url = new URL(todayRedirect("?new=1&pick=focus&category=2&search=old&status=done&today_offset=20"), "https://example.test");
    expect(url.pathname).toBe("/app/tasks");
    expect(Object.fromEntries(url.searchParams)).toEqual({ new: "1", pick: "focus", category: "2", search: "old", status: "done", period: "today", offset: "20", completed: "1" });
  });
});

it("rejects malformed calendar dates and inverted ranges without throwing during URL parsing", () => {
  for (const query of ["from=oops", "from=2026-02-31", "from=2026-11-18&through=2026-11-16"]) {
    const params = new URLSearchParams(query);
    expect(rangeError(params)).toBeTruthy();
    expect(() => listFilters(params, summary)).not.toThrow();
  }
});
