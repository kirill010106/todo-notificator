import { safeTimeZone } from "../../lib/timezone";
import type { TaskSummary } from "../../lib/types";
export const periods = [["all", "Все"], ["today", "Сегодня"], ["overdue", "Просроченные"], ["upcoming", "Предстоящие"], ["undated", "Без срока"]] as const;
export const filterNames = ["category", "categories", "uncategorized", "reminders", "from", "through"];
export function rangeError(params: URLSearchParams) {
  const from = params.get("from"), through = params.get("through");
  for (const value of [from, through]) {
    if (!value) continue;
    const date = new Date(`${value}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value)
      return "Укажи существующую дату в формате ГГГГ-ММ-ДД.";
  }
  return from && through && from > through ? "Начало диапазона должно быть не позже его конца." : "";
}
export function commonFilters(params: URLSearchParams) {
  const result = new URLSearchParams();
  if (params.get("search"))
    result.set("search", params.get("search")!);
  const ids = params.get("categories") || params.get("category");
  if (ids)
    result.set("category_ids", ids);
  if (params.get("uncategorized") === "true")
    result.set("include_uncategorized", "true");
  if (["true", "false"].includes(params.get("reminders") || ""))
    result.set("has_reminders", params.get("reminders")!);
  return result;
}
// Resolve calendar midnight in the profile zone, including 23/25-hour days.
export function calendarBoundary(date: string, zone: string, nextDay = false) {
  const [year, month, day] = date.split("-").map(Number);
  const target = Date.UTC(year, month - 1, day + Number(nextDay));
  const formatter = new Intl.DateTimeFormat("en-GB", { timeZone: safeTimeZone(zone), year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  let value = target;
  for (let i = 0; i < 4; i++) {
    const parts = Object.fromEntries(formatter.formatToParts(value).map(p => [p.type, Number(p.value)]));
    const local = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
    value += target - local;
  }
  return new Date(value).toISOString();
}
export function listFilters(params: URLSearchParams, summary: TaskSummary) {
  const result = commonFilters(params);
  const from = params.get("from"), through = params.get("through");
  if ((from || through) && !rangeError(params)) {
    if (from)
      result.set("deadline_from", calendarBoundary(from, summary.timezone));
    if (through)
      result.set("deadline_before", calendarBoundary(through, summary.timezone, true));
  }
  else {
    switch (params.get("period")) {
      case "today":
        result.set("deadline_from", summary.day_start);
        result.set("deadline_before", summary.day_end);
        break;
      case "overdue":
        result.set("deadline_before", summary.day_start);
        break;
      case "upcoming":
        result.set("deadline_from", summary.day_end);
        break;
      case "undated":
        result.set("has_deadline", "false");
        break;
    }
  }
  result.set("sort_by", params.get("sort") === "deadline" ? "deadline" : "created_at");
  result.set("order", params.get("sort") === "deadline" ? "asc" : "desc");
  return result;
}
export function todayRedirect(search: string) {
  const params = new URLSearchParams(search);
  if (!params.has("from") && !params.has("through"))
    params.set("period", "today");
  if (params.has("today_offset"))
    params.set("offset", params.get("today_offset")!);
  params.delete("today_offset");
  params.delete("overdue_offset");
  if (params.get("status") === "done")
    params.set("completed", "1");
  return `/app/tasks?${params}`;
}
