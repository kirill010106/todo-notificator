import { fireEvent, render, screen, waitFor, act, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TasksPage } from "./Tasks";
import { api } from "../../lib/api";
import type { Task, TaskSummary } from "../../lib/types";
const refresh = vi.fn();
vi.mock("../../app/context", () => ({ useApp: () => ({ data: { user: { id: 1, timezone: "Europe/Moscow" }, categories: [{ id: 1, name: "Работа" }, { id: 2, name: "Личное" }] }, refresh, notify: vi.fn(), award: vi.fn() }) }));
vi.mock("../focus/Focus", () => ({ useFocus: () => ({ busy: false, session: null, requestStart: vi.fn(), chooseTask: vi.fn() }) }));
vi.mock("../../lib/api", async () => ({ ...(await vi.importActual<typeof import("../../lib/api")>("../../lib/api")), api: vi.fn() }));
const task = (id: number, title: string, status: Task["status"] = "pending"): Task => ({ id, title, status, description: "", completed_at: null });
const summary: TaskSummary = { server_now: "2026-11-16T12:00:00Z", timezone: "Europe/Moscow", day_start: "2026-11-15T21:00:00Z", day_end: "2026-11-16T21:00:00Z", counts: { all: 30, today: 2, overdue: 1, upcoming: 3, undated: 24 } };
function Location() {
  return <output aria-label="URL">
    {useLocation().search}
  </output>;
}
function mount(search = "") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}>
    <MemoryRouter initialEntries={[`/app/tasks${search}`]}>
      <TasksPage />
      <Location />
    </MemoryRouter>
  </QueryClientProvider>);
  return client;
}
function page(tasks: Task[], total = tasks.length, offset = 0) { return { tasks, pagination: { limit: 20, total, offset } }; }
beforeEach(() => { vi.mocked(api).mockReset(); refresh.mockReset(); });
describe("unified tasks", () => {
  it("keeps filter edits as a draft and applies the same conditions to both lists", async () => {
    vi.mocked(api).mockImplementation(async (path) => path.startsWith("/tasks/summary") ? summary : page([]) as never);
    mount("?search=описание&period=today");
    await screen.findByText("Активных задач по запросу нет");
    fireEvent.click(screen.getByRole("button", { name: "Фильтры" }));
    fireEvent.click(screen.getByLabelText("Работа"));
    fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByLabelText("URL").textContent).not.toContain("categories");
    fireEvent.click(screen.getByRole("button", { name: "Фильтры" }));
    expect(screen.getByLabelText("Работа")).not.toBeChecked();
    fireEvent.click(screen.getByLabelText("Работа"));
    fireEvent.click(screen.getByLabelText("Без категории"));
    fireEvent.change(screen.getByLabelText("Напоминания"), { target: { value: "true" } });
    fireEvent.click(screen.getByRole("button", { name: "Применить" }));
    await waitFor(() => {
      const lists = vi.mocked(api).mock.calls.map(([path]) => new URL(path, "https://example.test")).filter(url => url.pathname === "/tasks" && url.searchParams.get("category_ids") === "1");
      expect(lists.map(url => url.searchParams.get("status"))).toEqual(expect.arrayContaining(["pending", "done"]));
      lists.forEach(url => { expect(url.searchParams.get("include_uncategorized")).toBe("true"); expect(url.searchParams.get("search")).toBe("описание"); expect(url.searchParams.get("deadline_from")).toBe(summary.day_start); });
    });
    fireEvent.click(await screen.findByRole("button", { name: /Завершённые · 0/ }));
    expect(screen.getByRole("button", { name: /Завершённые · 0/ })).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(screen.getByRole("button", { name: "Искать во всех задачах" }));
    expect(screen.getByLabelText("URL").textContent).toContain("search=");
    expect(screen.getByLabelText("URL").textContent).not.toContain("categories");
    expect(screen.getByLabelText("URL").textContent).not.toContain("period");
  });
  for (const oldFirst of [true, false])
    it(`ignores stale search responses, old response resolves ${oldFirst ? "first" : "last"}`, async () => {
      let resolveOld!: (value: unknown) => void, resolveNew!: (value: unknown) => void;
      const old = new Promise(resolve => { resolveOld = resolve; }), fresh = new Promise(resolve => { resolveNew = resolve; });
      vi.mocked(api).mockImplementation((path) => {
        if (path.startsWith("/tasks/summary"))
          return Promise.resolve(summary) as never;
        const params = new URL(path, "https://example.test").searchParams;
        if (params.get("status") === "done")
          return Promise.resolve(page([])) as never;
        if (params.get("search") === "старое")
          return old as never;
        if (params.get("search") === "новое")
          return fresh as never;
        return Promise.resolve(page([])) as never;
      });
      mount();
      await screen.findByText("Здесь пока тихо");
      fireEvent.change(screen.getByLabelText("Поиск задач"), { target: { value: "старое" } });
      fireEvent.click(screen.getByRole("button", { name: "Искать", exact: true }));
      await waitFor(() => expect(vi.mocked(api).mock.calls.some(([path]) => path.includes("status=pending") && decodeURIComponent(path).includes("старое"))).toBe(true));
      fireEvent.change(screen.getByLabelText("Поиск задач"), { target: { value: "новое" } });
      fireEvent.click(screen.getByRole("button", { name: "Искать", exact: true }));
      await waitFor(() => expect(vi.mocked(api).mock.calls.some(([path]) => path.includes("status=pending") && decodeURIComponent(path).includes("новое"))).toBe(true));
      await act(async () => { (oldFirst ? resolveOld : resolveNew)(page([task(oldFirst ? 1 : 2, oldFirst ? "Старый результат" : "Новый результат")])); });
      await act(async () => { (oldFirst ? resolveNew : resolveOld)(page([task(oldFirst ? 2 : 1, oldFirst ? "Новый результат" : "Старый результат")])); });
      expect(await screen.findByText("Новый результат")).toBeVisible();
      expect(screen.queryByText("Старый результат")).not.toBeInTheDocument();
    });
  it("preserves completed pages after a next-page failure and retries without changing pending pagination", async () => {
    let failed = true;
    vi.mocked(api).mockImplementation(async (path) => {
      if (path.startsWith("/tasks/summary"))
        return summary as never;
      const params = new URL(path, "https://example.test").searchParams;
      if (params.get("status") === "pending")
        return page([task(1, "Активная")], 40, 20) as never;
      if (params.get("offset") === "20") {
        if (failed)
          throw new Error("network");
        return page([task(2, "Первая завершённая", "done"), task(22, "Вторая завершённая", "done")], 21, 20) as never;
      }
      return page([task(2, "Первая завершённая", "done")], 21) as never;
    });
    mount("?offset=20&completed=1");
    expect(await screen.findByText("Первая завершённая")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Показать ещё завершённые" }));
    await screen.findByText("Не удалось загрузить завершённые");
    expect(screen.getByText("Первая завершённая")).toBeVisible();
    expect(screen.getByText("Активная")).toBeVisible();
    expect(screen.getByLabelText("URL").textContent).toContain("offset=20");
    failed = false;
    fireEvent.click(screen.getByRole("button", { name: /Попробовать снова/ }));
    expect(await screen.findByText("Вторая завершённая")).toBeVisible();
    expect(screen.getAllByText("Первая завершённая")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Показать ещё завершённые" })).not.toBeInTheDocument();
  });
  it("keeps undo at the original row, waits for confirmed completion and does not invent completion time", async () => {
    let resolveComplete!: (value: unknown) => void;
    const pending = Array.from({ length: 20 }, (_, i) => task(i + 1, `Задача ${i + 1}`));
    vi.mocked(api).mockImplementation((path, options) => {
      if (options?.method === "PATCH")
        return new Promise(resolve => { resolveComplete = resolve; }) as never;
      if (path.startsWith("/tasks/summary"))
        return Promise.resolve(summary) as never;
      return Promise.resolve(page(path.includes("status=done") ? [] : pending)) as never;
    });
    mount();
    await screen.findByText("Задача 1");
    fireEvent.click(screen.getByRole("button", { name: "Завершить: Задача 2", exact: true }));
    expect(screen.queryByRole("button", { name: "Вернуть в работу" })).not.toBeInTheDocument();
    await act(async () => resolveComplete({}));
    const undo = await screen.findByRole("button", { name: "Вернуть в работу", exact: true });
    expect(undo.closest("article")?.textContent).toContain("Задача 2");
    expect(screen.queryByText(/^Выполнено /)).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByText("«Задача 2» завершена")).toBeVisible(), { timeout: 2500 });
    const notice = screen.getByText("«Задача 2» завершена").parentElement!;
    expect(notice.previousElementSibling?.textContent).toContain("Задача 1");
    expect(notice.nextElementSibling?.textContent).toContain("Задача 3");
  });
});

  it("explains malformed URL ranges and lets the user clear them", async () => {
    vi.mocked(api).mockImplementation(async path => path.startsWith("/tasks/summary") ? summary : page([]) as never);
    mount("?from=2026-02-31&search=описание");
    expect(await screen.findByText("Проверь диапазон срока")).toBeVisible();
    expect(vi.mocked(api).mock.calls.some(([path]) => path.startsWith("/tasks?"))).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Сбросить диапазон" }));
    expect(await screen.findByText("Активных задач по запросу нет")).toBeVisible();
    expect(screen.getByLabelText("URL").textContent).toContain("search=");
  });
  it("uses profile time and server now, even when the device clock is behind", async () => {
    vi.mocked(api).mockImplementation(async path => path.startsWith("/tasks/summary") ? summary : page(path.includes("status=done") ? [] : [{...task(1, "Срок профиля"), deadline: "2026-11-16T10:00:00Z"}]) as never);
    mount();
    expect(await screen.findByText("Срок профиля")).toBeVisible();
    expect(screen.getByText(/16 нояб., 13:00/)).toBeVisible();
    expect(screen.getByText("Время истекло")).toBeVisible();
  });
  it("does not overwrite a dirty detail editor when detail data refetches", async () => {
    let title = "До изменения";
    vi.mocked(api).mockImplementation(async path => path.startsWith("/tasks/summary") ? summary : path === "/tasks/99" ? { task: task(99, title) } : page([]) as never);
    const client = mount("?task=99");
    expect(await screen.findByLabelText("Название")).toHaveValue("До изменения");
    fireEvent.change(screen.getByLabelText("Название"), { target: {value: "Мой черновик"} });
    title = "Фоновая версия";
    await act(async () => { await client.invalidateQueries({ queryKey: ["tasks", "detail"] }); });
    expect(screen.getByLabelText("Название")).toHaveValue("Мой черновик");
  });

for (const removing of [false, true]) it(`keeps previous-page navigation when the last row is ${removing ? "deleted" : "completed"}`, async () => {
  let last = true;
  vi.mocked(api).mockImplementation(async (path, options) => {
    if (options?.method) { last = false; return {} as never; }
    if (path.startsWith("/tasks/summary")) return summary as never;
    if (path.includes("status=done")) return page([]) as never;
    return page(last ? [task(21, "Последняя на странице")] : [], last ? 21 : 20, 20) as never;
  });
  const client = mount("?offset=20");
  refresh.mockImplementation(() => client.invalidateQueries({ queryKey: ["tasks", "list"] }));
  await screen.findByText("Последняя на странице");
  if (removing) {
    fireEvent.click(screen.getByRole("button", { name: "Выбрать", exact: true }));
    fireEvent.click(screen.getByLabelText("Выбрать: Последняя на странице"));
    fireEvent.click(screen.getByRole("button", { name: "Удалить", exact: true }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Удалить", exact: true }));
  } else fireEvent.click(screen.getByRole("button", { name: "Завершить: Последняя на странице" }));
  expect(await screen.findByText("Эта страница опустела. Можно вернуться на предыдущую.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Назад", exact: true })).toBeEnabled();
  if (!removing) expect(screen.getByRole("button", { name: "Вернуть в работу", exact: true })).toBeVisible();
});
