import { useEffect, useRef, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { useNavigate, useSearchParams, Link } from "react-router-dom";
import { Plus, Search, Clock3, Check, Trash2, SlidersHorizontal, Circle, Bell, Play, MoreHorizontal, ChevronDown, X } from "lucide-react";
import { api, errorText, json } from "../../lib/api";
import { command, actionNotice } from "../../lib/commands";
import { safeTimeZone } from "../../lib/timezone";
import { dateLabel } from "../../lib/tasks";
import type { Task, TaskPage, TaskSummary, ActionResponse } from "../../lib/types";
import { useApp } from "../../app/context";
import { useFocus } from "../focus/Focus";
import { Button, Sheet, Heading, State } from "../../components/ui";
import { commonFilters, listFilters, filterNames, periods, rangeError } from "./task-filters";
import { TaskEditor } from "./TaskEditor";
import s from "../../styles/App.module.css";
import u from "./Tasks.module.css";
export { TaskEditor } from "./TaskEditor";
export function TasksPage() {
  const { data, notify, refresh, award } = useApp();
  const focus = useFocus();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const picking = params.get("pick") === "focus";
  const burnt = !picking && params.get("status") === "burnt";
  const period = params.get("period") || "all";
  const [editor, setEditor] = useState(false), [editing, setEditing] = useState<Task | null>(null);
  const [selected, setSelected] = useState<number[]>([]), [selecting, setSelecting] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const running = useRef(false);
  const [deleteIds, setDeleteIds] = useState<number[]>([]);
  const [search, setSearch] = useState(params.get("search") || "");
  const [draft, setDraft] = useState<URLSearchParams | null>(null);
  const [savedId, setSavedId] = useState<number | null>(null);
  const [recent, setRecent] = useState<Task[]>([]);
  const [lingering, setLingering] = useState<number[]>([]);
  const completionPositions = useRef(new Map<number, number>());
  const [clock, setClock] = useState(Date.now());
  const listContext = new URLSearchParams(params);
  ["completed", "task", "new", "done_offset"].forEach(name => listContext.delete(name));
  const userId = useRef(data.user.id);
  userId.current = data.user.id;
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { const timer = setInterval(() => setClock(Date.now()), 30000); return () => clearInterval(timer); }, []);
  const update = (change: (next: URLSearchParams) => void, reset = true, replace = false) => {
    const next = new URLSearchParams(params);
    change(next);
    if (reset) {
      next.delete("offset");
      next.delete("done_offset");
    }
    setParams(next, { replace });
  };
  const setFilter = (name: string, value: string) => update(next => { value ? next.set(name, value) : next.delete(name); });
  const create = () => { setEditing(null); setEditor(true); };
  useEffect(() => { setSelected([]); setSelecting(false); setRecent([]); setLingering([]); }, [listContext.toString(), data.user.id]);
  useEffect(() => { setSearch(params.get("search") || ""); }, [params.get("search")]);
  useEffect(() => {
    if (search === (params.get("search") || ""))
      return;
    const timer = setTimeout(() => setFilter("search", search.trim()), 350);
    return () => clearTimeout(timer);
  }, [search, params.toString()]);
  const common = commonFilters(params).toString();
  const summary = useQuery({
    queryKey: ["tasks", "summary", data.user.id, data.user.timezone, common],
    queryFn: ({ signal }) => api<TaskSummary>(`/tasks/summary?${common}`, { signal }),
    refetchInterval: 30000,
  });
  useEffect(() => {
    if (params.get("new") === "1" && summary.data) {
      create();
      update(next => next.delete("new"), false, true);
    }
  }, [params.toString(), !!summary.data]);
  const serverNow = summary.data ? Date.parse(summary.data.server_now) + Math.max(0, clock - summary.dataUpdatedAt) : clock;
  const zone = safeTimeZone(summary.data?.timezone || data.user.timezone);
  const rangeProblem = rangeError(params);
  const filters = summary.data ? listFilters(params, summary.data).toString() : "";
  const offset = Math.max(0, Number(params.get("offset")) || 0);
  const doneOffset = Math.max(0, Number(params.get("done_offset")) || 0);
  const completedOpen = !picking && params.get("completed") !== "0" && (params.get("completed") === "1" || params.get("status") === "done" || !!params.get("search"));
  const query = useQuery({
    queryKey: ["tasks", "list", data.user.id, burnt ? "burnt" : "pending", filters, offset],
    enabled: !!summary.data && !rangeProblem,
    queryFn: ({ signal }) => api<TaskPage>(`/tasks?${filters}&status=${burnt ? "burnt" : "pending"}&limit=20&offset=${offset}`, { signal }),
  });
  const completed = useInfiniteQuery({
    queryKey: ["tasks", "completed", data.user.id, filters],
    enabled: !!summary.data && !picking && !burnt && !rangeProblem,
    initialPageParam: 0,
    queryFn: ({ signal, pageParam }) => api<TaskPage>(`/tasks?${filters}&status=done&limit=20&offset=${pageParam}`, { signal }),
    getNextPageParam: page => page.pagination.offset + page.pagination.limit < page.pagination.total ? page.pagination.offset + page.pagination.limit : undefined,
  });
  useEffect(() => {
    if (completedOpen && completed.hasNextPage && !completed.isFetching && !completed.isError && (completed.data?.pages.length || 0) <= Math.floor(doneOffset / 20))
      void completed.fetchNextPage();
  }, [completedOpen, doneOffset, completed.data, completed.isFetching, completed.isError, completed.hasNextPage]);
  const doneTasks = [...new Map((completed.data?.pages.slice(0, Math.floor(doneOffset / 20) + 1).flatMap(page => page.tasks || []) || []).map(task => [task.id, task])).values()];
  const doneTotal = completed.data?.pages[0]?.pagination.total;
  const moreCompleted = completed.hasNextPage || (completed.data?.pages.length || 0) > Math.floor(doneOffset / 20) + 1;
  const tasks = query.data?.tasks || [];
  const completedIds = new Set(recent.map(task => task.id));
  const displayTasks = tasks.filter(task => !completedIds.has(task.id));
  recent.forEach(task => displayTasks.splice(Math.min(completionPositions.current.get(task.id) ?? displayTasks.length, displayTasks.length), 0, task));
  const detailId = Number(params.get("task")) || 0;
  const detail = useQuery({
    queryKey: ["tasks", "detail", data.user.id, detailId], enabled: !!detailId, queryFn: ({ signal }) => api<{
      task: Task;
    }>(`/tasks/${detailId}`, { signal })
  });
  const openedDetail = useRef(0);
  useEffect(() => {
    if (!detailId)
      openedDetail.current = 0;
    else if (detail.data && openedDetail.current !== detailId) {
      openedDetail.current = detailId;
      setEditing(detail.data.task);
      setEditor(true);
    }
  }, [detailId, detail.data]);
  const closeEditor = () => {
    setEditor(false); if (detailId)
      update(next => next.delete("task"), false, true);
  };
  const run = async (action: () => Promise<unknown>, message: string, onSuccess?: (result?: ActionResponse & {
    task?: Task;
  }) => void) => {
    if (running.current)
      return;
    const account = data.user.id;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await action() as ActionResponse | undefined;
      if (!mounted.current || userId.current !== account)
        return;
      onSuccess?.(result);
      setSelected([]);
      setDeleteIds([]);
      const text = result?.rewards ? actionNotice(account, result, message) : message;
      if (text)
        notify(text);
      try {
        await refresh();
      }
      catch {
        notify("Изменения сохранены. Обнови список, чтобы увидеть их.");
      }
    }
    catch (e) {
      if (mounted.current && userId.current === account)
        setError(errorText(e));
    }
    finally {
      running.current = false;
      if (mounted.current)
        setBusy(false);
    }
  };
  const toggle = (task: Task) => void run(() => command(data.user.id, `/tasks/${task.id}`, { status: task.status === "done" ? "pending" : "done" }, "PATCH"), task.status === "done" ? "Задача снова открыта. XP и монеты сохранены." : "Ещё одно дело завершено.", (result) => {
    if (task.status === "done") {
      setRecent(list => list.filter(item => item.id !== task.id));
      setLingering(ids => ids.filter(id => id !== task.id));
    }
    else {
      award(`task:${task.id}`, 5);
      completionPositions.current.set(task.id, tasks.findIndex(item => item.id === task.id));
      setRecent(list => [...list.filter(item => item.id !== task.id), result?.task || { ...task, status: "done", completed_at: null }]);
      setLingering(ids => [...ids, task.id]);
      setTimeout(() => {
        if (mounted.current && userId.current === data.user.id)
          setLingering(ids => ids.filter(id => id !== task.id));
      }, 1800);
    }
  });
  const pick = (task: Task) => {
    if (task.status !== "pending" || focus.busy || focus.session)
      return;
    focus.chooseTask(task);
    navigate("/app/focus");
  };
  const resetFilters = (next: URLSearchParams) => { filterNames.forEach(name => next.delete(name)); next.delete("period"); next.delete("status"); };
  const filterCount = filterNames.filter(name => params.has(name)).length;
  const scope = params.has("from") || params.has("through") ? "Выбранный диапазон" : periods.find(([key]) => key === period)?.[1] || "Все";
  const renderTasks = (list: Task[], active = false) => <div className={s.taskList}>
    {list.map(task => active && completedIds.has(task.id) && !lingering.includes(task.id) ? <div key={task.id} className={u.contextNotice}>
      <span>
        «
        {task.title}
        » завершена
      </span>
      <Button quiet disabled={busy} onClick={() => toggle(task)}>
        Вернуть в работу
      </Button>
    </div> : <article className={`${s.taskRow} ${task.status === "done" ? s.taskDone : ""}`} key={task.id}>
      {selecting && !picking && <input
        type="checkbox"
        className={s.selectCheck}
        aria-label={`Выбрать: ${task.title}`}
        checked={selected.includes(task.id)}
        disabled={busy}
        onChange={e => setSelected(ids => e.target.checked ? [...ids, task.id] : ids.filter(id => id !== task.id))} />}
      <button
        className={s.complete}
        disabled={busy || task.status === "burnt" || (picking && (focus.busy || !!focus.session))}
        onClick={() => picking ? pick(task) : toggle(task)}
        aria-label={`${picking ? "Выбрать для фокуса" : task.status === "done" ? "Вернуть в работу" : "Завершить"}: ${task.title}`}>
        {task.status === "done" ? <Check size={19} /> : <Circle size={21} />}
      </button>
      <button
        className={s.taskBody}
        onClick={() => {
          if (picking)
            pick(task);
          else {
            setEditing(task);
            setEditor(true);
          }
        }}>
        <strong>
          {task.title}
        </strong>
        <span className={`${s.taskMeta} ${u.metadata}`} title={`Часовой пояс: ${zone}`}>
          {task.category_id && <span className={s.categoryDot}>
            {data.categories.find(cat => cat.id === task.category_id)?.name || "Категория"}
          </span>}
          <span>
            <Clock3 size={12} />
            {dateLabel(task.deadline, zone)}
          </span>
          {task.status === "pending" && task.deadline && Date.parse(task.deadline) < serverNow && <span className={s.danger}>
            Время истекло
          </span>}
          {task.reminders?.some(r => r.status === "scheduled") && <Bell size={12} aria-label="Напоминание запланировано" />}
          {task.status === "done" && task.completed_at && <span>
            Выполнено{" "}
            {dateLabel(task.completed_at, zone)}
          </span>}
          {task.status === "burnt" && <span className={s.danger}>
            Сожжена
          </span>}
        </span>
      </button>
      {picking ? <Button
        quiet
        disabled={focus.busy || !!focus.session || task.status !== "pending"}
        onClick={() => pick(task)}>
        Выбрать
      </Button> : <div className={u.rowActions}>
        {task.status === "done" && recent.some(item => item.id === task.id) && <Button quiet className={u.undo} disabled={busy} onClick={() => toggle(task)}>
          Вернуть в работу
        </Button>}
        <Menu.Root>
          <Menu.Trigger className={s.iconButton} disabled={busy} aria-label={`Действия: ${task.title}`}>
            <MoreHorizontal size={20} />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Content className={s.dropdown} align="end" sideOffset={8}>
              {task.status === "done" && <Menu.Item className={s.taskMenuItem} disabled={busy} onSelect={() => toggle(task)}>
                <Circle size={16} />
                Вернуть в работу
              </Menu.Item>}
              <Menu.Item
                className={s.taskMenuItem}
                disabled={focus.busy || !!focus.session || task.status !== "pending"}
                onSelect={() => focus.requestStart(task, () => navigate("/app/focus"))}>
                <Play size={16} />
                Начать фокус
              </Menu.Item>
              <Menu.Item className={s.taskMenuItem} disabled={busy} onSelect={() => setDeleteIds([task.id])}>
                <Trash2 size={16} />
                Удалить
              </Menu.Item>
            </Menu.Content>
          </Menu.Portal>
        </Menu.Root>
      </div>}
    </article>)}
  </div>;
  const periodChange = (value: string) => update(next => { next.set("period", value); next.delete("from"); next.delete("through"); next.delete("status"); });
  const periodLabel = (key: typeof periods[number][0], label: string) => `${label}${summary.data ? ` · ${summary.data.counts[key]}` : ""}`;
  return <div className={`${s.tasksPage} ${u.page}`}>
    <Heading
      eyebrow={new Date(summary.data?.server_now || clock).toLocaleDateString("ru-RU", { timeZone: safeTimeZone(data.user.timezone), weekday: "long", day: "numeric", month: "long" })}
      title={picking ? "Выбери задачу для фокуса" : "Мои задачи"}
      action={<Button className={s.taskCreateButton} onClick={create}>
        <Plus size={18} />
        Новая задача
      </Button>} />
    {picking && <p className={s.notice}>
      Выбор задачи ещё не запускает таймер.
      <Link to="/app/focus">
        Вернуться к фокусу
      </Link>
    </p>}
    <div className={u.toolbar}>
      <form
        className={s.search}
        onSubmit={e => { e.preventDefault(); setFilter("search", search.trim()); }}>
        <Search size={17} />
        <input
          aria-label="Поиск задач"
          placeholder="Поиск по названию и описанию"
          value={search}
          onChange={e => setSearch(e.target.value)} />
        <button aria-label="Искать" type="submit">
          <Search size={17} />
        </button>
      </form>
      <Button quiet aria-expanded={!!draft} onClick={() => setDraft(new URLSearchParams(params))}>
        <SlidersHorizontal size={16} />
        Фильтры
        {filterCount ? ` (${filterCount})` : ""}
      </Button>
    </div>
    <div className={u.timeControls}>
    <div className={u.periods} aria-label="Период задач">
      {periods.map(([key, label]) => <button
        key={key}
        aria-pressed={!params.has("from") && !params.has("through") && !burnt && period === key}
        onClick={() => periodChange(key)}>
        {periodLabel(key, label)}
      </button>)}
    </div>
    <label className={u.mobilePeriod}>
      <select
        aria-label="Период задач"
        value={params.has("from") || params.has("through") ? "range" : burnt ? "burnt" : period}
        onChange={e => periodChange(e.target.value)}>
        {periods.map(([key, label]) => <option key={key} value={key}>
          {periodLabel(key, label)}
        </option>)}
        {(params.has("from") || params.has("through")) && <option value="range">
          Выбранный диапазон
        </option>}
        {burnt && <option value="burnt">
          Сожжённые
        </option>}
      </select>
    </label>
        <select
          className={u.sort}
          aria-label="Сортировка"
          value={params.get("sort") || "created_at"}
          onChange={e => setFilter("sort", e.target.value)}>
          <option value="created_at">
            Сначала новые
          </option>
          <option value="deadline">
            По сроку
          </option>
        </select>
    </div>
    <div className={u.chips}>
      {(params.get("categories") || params.get("category") || "").split(",").filter(Boolean).map(id => <button
        key={id}
        onClick={() => update(next => { const ids = (next.get("categories") || next.get("category") || "").split(",").filter(item => item !== id); next.delete("category"); ids.length ? next.set("categories", ids.join(",")) : next.delete("categories"); })}>
        {data.categories.find(cat => String(cat.id) === id)?.name || "Категория"}
        <X size={13} />
      </button>)}
      {params.get("uncategorized") === "true" && <button onClick={() => setFilter("uncategorized", "")}>
        Без категории
        <X size={13} />
      </button>}
      {params.has("reminders") && <button onClick={() => setFilter("reminders", "")}>
        {params.get("reminders") === "true" ? "С напоминанием" : "Без напоминаний"}
        <X size={13} />
      </button>}
      {(params.has("from") || params.has("through")) && <button onClick={() => update(next => { next.delete("from"); next.delete("through"); })}>
        {params.get("from") || "…"}
        —
        {params.get("through") || "…"}
        <X size={13} />
      </button>}
      {filterCount > 0 && <Button quiet onClick={() => update(resetFilters)}>
        Сбросить фильтры
      </Button>}
    </div>
    {params.get("search") && <p className={u.scope}>Поиск в «{burnt ? "Сожжённые" : scope}»: активные{!picking && " и завершённые"}.</p>}

    {(error || (detail.isError && detailId)) && <p role="alert" className={s.error}>
      {error || errorText(detail.error)}
    </p>}
    {savedId && <div className={u.contextNotice}>
      <span>
        Задача сохранена. Текущие фильтры сохранены.
      </span>
      <Button quiet onClick={() => update(next => next.set("task", String(savedId)), false)}>
        Показать задачу
      </Button>
      <button
        className={s.iconButton}
        aria-label="Скрыть сообщение о сохранении"
        onClick={() => setSavedId(null)}>
        <X size={18} />
      </button>
    </div>}
    <div className={u.listHeading}>
      <h2>
        {burnt ? "Сожжённые" : "В работе"}
        {query.data ? ` · ${query.data.pagination.total}` : ""}
      </h2>
      <div>
        {!picking && <Button
          quiet
          disabled={busy}
          aria-pressed={selecting}
          onClick={() => { setSelecting(value => !value); setSelected([]); }}>
          {selecting ? "Отменить выбор" : "Выбрать"}
        </Button>}

      </div>
    </div>
    {selected.length > 0 && <div className={s.bulk}>
      <span>
        Выбрано:
        {selected.length}
      </span>
      <Button
        quiet
        disabled={busy || burnt}
        onClick={() => void run(() => command(data.user.id, "/tasks/bulk-complete", { task_ids: selected }), "Задачи завершены.")}>
        Завершить
      </Button>
      <Button quiet disabled={busy} onClick={() => setDeleteIds(selected)}>
        Удалить
      </Button>
    </div>}
    {rangeProblem ? <State title="Проверь диапазон срока">{rangeProblem}</State> : summary.isPending || (summary.data && query.isPending) ? <State title="Собираем твои задачи…" loading /> : summary.isError ? <State title="Не удалось загрузить периоды" retry={() => void summary.refetch()}>
      {errorText(summary.error)}
    </State> : query.isError ? <State title="Не удалось загрузить задачи" retry={() => void query.refetch()}>
      {errorText(query.error)}
    </State> : displayTasks.length ? renderTasks(displayTasks, true) : <State title={params.get("search") ? "Активных задач по запросу нет" : "Здесь пока тихо"}>
      {params.get("search") ? "Проверь завершённые ниже или расширь область поиска." : "Добавь задачу или попробуй другие фильтры."}
    </State>}
    {rangeProblem && <Button quiet onClick={() => update(next => { next.delete("from"); next.delete("through"); })}>Сбросить диапазон</Button>}
    {params.get("search") && <Button quiet onClick={() => update(resetFilters)}>
      Искать во всех задачах
    </Button>}
    {query.data && offset > 0 && !tasks.length && <p className={s.notice}>Эта страница опустела. Можно вернуться на предыдущую.</p>}
    {query.data && (query.data.pagination.total > 20 || offset > 0) && <div className={s.pagination}>
      <Button
        quiet
        disabled={!offset}
        onClick={() => update(next => next.set("offset", String(Math.max(0, offset - 20))), false)}>
        Назад
      </Button>
      <span>
        Страница {Math.floor(offset / 20) + 1}
      </span>
      <Button
        quiet
        disabled={offset + 20 >= query.data.pagination.total}
        onClick={() => update(next => next.set("offset", String(offset + 20)), false)}>
        Далее
      </Button>
    </div>}
    {!picking && !burnt && !rangeProblem && <section className={u.completed}>
      <button
        className={u.completedToggle}
        aria-expanded={completedOpen}
        onClick={() => update(next => { next.delete("status"); next.set("completed", completedOpen ? "0" : "1"); }, false)}>
        <Check size={17} />
        Завершённые
        {doneTotal !== undefined ? ` · ${doneTotal}` : ""}
        <ChevronDown size={17} />
      </button>
      {completedOpen && <>{doneTasks.length > 0 && renderTasks(doneTasks)}{completed.isFetching && <p role="status">
        Загружаем завершённые…
      </p>}{completed.isError && <State
        title="Не удалось загрузить завершённые"
        retry={() => void (completed.isFetchNextPageError ? completed.fetchNextPage() : completed.refetch())}>
        {errorText(completed.error)}
      </State>}{!completed.isPending && !completed.isError && !doneTasks.length && <State title="Завершённых задач по этим условиям нет" />}{!completed.isError && moreCompleted && <Button
        quiet
        disabled={completed.isFetching}
        onClick={() => update(next => next.set("done_offset", String(doneOffset + 20)), false)}>
        Показать ещё завершённые
      </Button>}</>}
    </section>}
    {!picking && <Button
      quiet
      className={u.legacy}
      onClick={() => update(next => { next.get("status") === "burnt" ? next.delete("status") : next.set("status", "burnt"); })}>
      {burnt ? "Вернуться к задачам" : "Сожжённые задачи"}
    </Button>}
    <button className={s.fab} aria-label="Создать задачу" onClick={create}>
      <Plus size={26} />
    </button>
    <TaskEditor
      open={editor}
      task={editing}
      close={closeEditor}
      initialCategory={((params.get("categories") || params.get("category") || "").split(",").length === 1 && params.get("uncategorized") !== "true") ? params.get("categories") || params.get("category") || "" : ""}
      initialDeadline={!rangeProblem && params.get("from") && summary.data ? listFilters(params, summary.data).get("deadline_from") : period === "today" ? summary.data?.day_start : null}
      onSaved={id => setSavedId(id)} />
    <Sheet
      open={!!draft}
      onClose={() => setDraft(null)}
      title="Фильтры задач"
      description="Применяются к активным и завершённым задачам.">
      {draft && <form
        className={s.editor}
        onSubmit={e => {
          e.preventDefault(); update(next => {
            filterNames.forEach(name => { const value = draft.get(name); value ? next.set(name, value) : next.delete(name); }); if (draft.has("from") || draft.has("through"))
              next.delete("period");
          }); setDraft(null);
        }}>
        <fieldset className={u.categories}>
          <legend>
            Категории
          </legend>
          {data.categories.map(cat => {
            const ids = (draft.get("categories") || draft.get("category") || "").split(",").filter(Boolean); return <label key={cat.id}>
              <input
                type="checkbox"
                checked={ids.includes(String(cat.id))}
                onChange={e => { const next = new URLSearchParams(draft); next.delete("category"); const values = e.target.checked ? [...ids, String(cat.id)] : ids.filter(id => id !== String(cat.id)); values.length ? next.set("categories", values.join(",")) : next.delete("categories"); setDraft(next); }} />
              {cat.name}
            </label>;
          })}
          <label>
            <input
              type="checkbox"
              checked={draft.get("uncategorized") === "true"}
              onChange={e => { const next = new URLSearchParams(draft); e.target.checked ? next.set("uncategorized", "true") : next.delete("uncategorized"); setDraft(next); }} />
            Без категории
          </label>
        </fieldset>
        <label className={s.field}>
          Напоминания
          <select
            value={draft.get("reminders") || ""}
            onChange={e => { const next = new URLSearchParams(draft); e.target.value ? next.set("reminders", e.target.value) : next.delete("reminders"); setDraft(next); }}>
            <option value="">
              Все задачи
            </option>
            <option value="true">
              С напоминанием
            </option>
            <option value="false">
              Без напоминаний
            </option>
          </select>
        </label>
        <p className={s.muted}>
          Учитываются сохранённые напоминания, в том числе отправленные.
        </p>
        <label className={s.field}>
          Срок от
          <input
            type="date"
            value={draft.get("from") || ""}
            max={draft.get("through") || undefined}
            onChange={e => { const next = new URLSearchParams(draft); e.target.value ? next.set("from", e.target.value) : next.delete("from"); setDraft(next); }} />
        </label>
        <label className={s.field}>
          Срок по, включительно
          <input
            type="date"
            value={draft.get("through") || ""}
            min={draft.get("from") || undefined}
            onChange={e => { const next = new URLSearchParams(draft); e.target.value ? next.set("through", e.target.value) : next.delete("through"); setDraft(next); }} />
        </label>
        <Button type="submit">
          Применить
        </Button>
        <Button quiet type="button" onClick={() => setDraft(new URLSearchParams())}>
          Сбросить
        </Button>
      </form>}
    </Sheet>
    <Sheet
      open={deleteIds.length > 0}
      onClose={() => {
        if (!busy)
          setDeleteIds([]);
      }}
      title="Удалить задачи?"
      description="Это действие нельзя отменить."
      wide>
      <div className={s.stack}>
        <p>
          Будет удалено:{" "}
          {deleteIds.length}
          .
        </p>
        {error && <p className={s.error} role="alert">
          {error}
        </p>}
        <Button
          disabled={busy}
          onClick={() => void run(() => deleteIds.length === 1 ? api(`/tasks/${deleteIds[0]}`, { method: "DELETE" }) : api("/tasks/bulk-delete", { method: "POST", body: json({ task_ids: deleteIds }) }), "Задачи удалены.", () => setRecent(list => list.filter(task => !deleteIds.includes(task.id))))}>
          Удалить
        </Button>
        <Button quiet disabled={busy} onClick={() => setDeleteIds([])}>
          Оставить задачи
        </Button>
      </div>
    </Sheet>
  </div>;
}
