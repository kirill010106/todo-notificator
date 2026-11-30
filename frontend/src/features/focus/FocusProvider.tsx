import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError, errorText, json } from "../../lib/api";
import { command, actionNotice } from "../../lib/commands";
import { chime, playSecretSound } from "../../lib/sound";
import type { Session, FocusSnapshot, Task } from "../../lib/types";
import { Button, Sheet } from "../../components/ui";
import { useApp } from "../../app/context";
import u from "./Focus.module.css";

export function secondsLeft(session: Session | null, now: number) {
  if (!session) return 1500;
  return Math.min(
    session.duration_minutes * 60,
    Math.max(
      0,
      Math.ceil(
        (Date.parse(session.started_at) +
          session.duration_minutes * 60000 -
          now) /
          1000,
      ),
    ),
  );
}
// Compatibility helper for consumers of the old read-only endpoint.
export async function loadActiveSession(signal?: AbortSignal) {
  try {
    const result = await api<{ active_session?: Session | null }>(
      "/pomodoros/active",
      { signal },
    );
    return { session: result.active_session || null };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404)
      return { session: null };
    throw error;
  }
}
type Phase = "idle" | "focus" | "extra-break" | "rest";
interface FocusValue {
  selectedTask: Task | null;
  chooseTask: (task: Task | null) => void;
  requestStart: (task?: Task | null, onStarted?: () => void) => void;
  canCancel: boolean;
  cancel: () => Promise<void>;
  session: Session | null;
  seconds: number;
  phase: Phase;
  busy: boolean;
  error: string;
  breakId: string | null;
  checkBreak: (expectedId: string) => Promise<boolean>;
  start: (taskId?: number) => Promise<void>;
  stop: (
    action: "completed" | "abandoned",
    finish: boolean,
    rest?: boolean,
  ) => Promise<boolean>;
  pause: () => Promise<boolean>;
  resume: () => void;
  finishRest: () => void;
  retry: () => void;
}
const Context = createContext<FocusValue | null>(null);
function breakIdentity(state?: FocusSnapshot) {
  return state?.phase_ends_at && (state.phase === "extra_break" || state.phase === "recovery_break")
    ? `${state.phase}:${state.phase_ends_at}:${state.session?.id ?? "rest"}`
    : null;
}
export const useFocus = () => {
  const value = useContext(Context);
  if (!value) throw new Error("Missing focus provider");
  return value;
};
export function FocusProvider({ children }: { children: ReactNode }) {
  const { data, notify, refresh, award } = useApp();
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ["focus"],
    queryFn: ({ signal }) =>
      api<{ focus: FocusSnapshot }>("/me/focus", { signal }),
    ...(data.focus ? { initialData: { focus: data.focus } } : {}),
    staleTime: 5000,
    refetchInterval: 15000,
  });
  const [selectedTask, chooseTask] = useState<Task | null>(null);
  const [confirmation, setConfirmation] = useState<{
    task: Task | null;
    onStarted?: () => void;
  } | null>(null);
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [presenceError, setPresenceError] = useState("");
  const running = useRef(false);
  const attempted = useRef<number | null>(null);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const timer = setInterval(tick, 250);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);
  const state = query.data?.focus;
  const session = state?.session || null;
  useEffect(() => {
    let disposed = false;
    let pending = false;
    let needsReconcile = true;
    const controller = new AbortController();
    const confirm = async () => {
      if (pending || running.current) return;
      pending = true;
      try {
        const pendingKey = `todo:focus-exit:${data.user.id}`;
        const abandoned = Number(localStorage.getItem(pendingKey)) || 0;
        const result = await api<{ focus: FocusSnapshot }>("/me/focus/presence", {
          method: "POST", body: json({ session_id: session?.id || 0, abandon_session_id: abandoned }), signal: controller.signal,
        });
        if (!disposed) {
          needsReconcile = false;
          if (abandoned && localStorage.getItem(pendingKey) === String(abandoned))
            localStorage.removeItem(pendingKey);
          setPresenceError("");
          if (result.focus.session?.id !== session?.id || result.focus.last_interruption)
            await client.invalidateQueries({ queryKey: ["focus"] });
        }
      } catch (error) {
        if (!disposed) setPresenceError(errorText(error));
      } finally { pending = false; }
    };
    void confirm();
    const timer = setInterval(() => {
      if (session || needsReconcile || localStorage.getItem(`todo:focus-exit:${data.user.id}`))
        void confirm();
    }, 15000);
    const visible = () => { if (!document.hidden) void confirm(); };
    const warn = (event: BeforeUnloadEvent) => {
      if (session) { event.preventDefault(); event.returnValue = ""; }
    };
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("online", visible);
    if (session) window.addEventListener("beforeunload", warn);
    return () => {
      disposed = true;
      controller.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("online", visible);
      window.removeEventListener("beforeunload", warn);
    };
  }, [session?.id, data.user.id, client]);
  useEffect(() => {
    const interruption = state?.last_interruption;
    if (!interruption) return;
    const key = `todo:focus-interruption:${data.user.id}:${interruption.session_id}`;
    if (localStorage.getItem(key)) return;
    localStorage.setItem(key, "1");
    notify(interruption.reason === "logout"
      ? "Сессия прервана при выходе из аккаунта. Награда за фокус не начислена."
      : "Сессия прервана: связь с приложением отсутствовала больше минуты. Награда за фокус не начислена.");
  }, [state?.last_interruption?.session_id, data.user.id, notify]);
  const elapsed = Math.max(0, now - query.dataUpdatedAt);
  const serverNow = state ? Date.parse(state.server_now) + elapsed : now;
  const breakSeconds = state?.phase_ends_at
    ? Math.max(
        0,
        Math.ceil((Date.parse(state.phase_ends_at) - serverNow) / 1000),
      )
    : 0;
  const phase: Phase =
    state?.phase === "recovery_break"
      ? "rest"
      : state?.phase === "extra_break"
        ? "extra-break"
        : session
          ? "focus"
          : "idle";
  const workSeconds = state
    ? Math.max(0, state.remaining_work_seconds - Math.floor(elapsed / 1000))
    : 1500;
  const seconds =
    phase === "rest" || phase === "extra-break"
      ? breakSeconds
      : phase === "idle"
        ? 1500
        : workSeconds;
  const perform = async (path: string, body?: unknown) => {
    if (running.current) return null;
    running.current = true;
    setBusy(true);
    setError("");
    await client.cancelQueries({ queryKey: ["focus"] });
    try {
      const result = await command(data.user.id, path, body);
      if (path.endsWith("/stop") && (body as { action?: string } | undefined)?.action === "abandoned" && !result.result?.pomodoro_counted)
        playSecretSound(data.user.id);
      client.setQueryData(["focus"], { focus: result.focus });
      setNow(Date.now());
      if (result.result?.pomodoro_counted && session)
        award(`session:${session.id}`, 10);
      const message = path.endsWith("/stop")
        ? (result.result?.pomodoro_counted ? "Сессия завершена." : "Сессия завершена без награды за фокус.")
        : "";
      const text = actionNotice(data.user.id, result, message);
      if (text) notify(text);
      try { await refresh(); }
      catch { notify("Изменение сохранено. Обнови страницу, чтобы синхронизировать данные."); }
      return result;
    } catch (error) {
      setError(errorText(error));
      return null;
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  const start = async (taskId?: number) => {
    if (session) return false;
    const result = await perform(
      "/pomodoros/start",
      taskId ? { task_id: taskId } : {},
    );
    if (result) {
      attempted.current = null;
      notify("Время сосредоточиться. Сессия началась.");
    } else if (!running.current) {
      const restored = await query.refetch();
      if (!restored.isError && restored.data?.focus.phase === "focus" && restored.data.focus.session) {
        setError("");
        notify("Восстановлена активная сессия.");
        return true;
      }
      if (restored.isError) setError("Не удалось проверить активную сессию. Повтори попытку.");
    }
    return !!result;
  };
  const stop = async (action: "completed" | "abandoned", finish: boolean) => {
    if (!session) return false;
    return !!(await perform(`/pomodoros/${session.id}/stop`, {
      action,
      finish_task: finish,
    }));
  };
  const pause = async () =>
    session ? !!(await perform(`/pomodoros/${session.id}/pause`)) : false;
  const resume = () => {
    void perform("/me/focus/resume");
  };
  useEffect(() => {
    if (
      session &&
      phase === "focus" &&
      seconds === 0 &&
      !busy && !running.current &&
      attempted.current !== session.id
    ) {
      attempted.current = session.id;
      void query.refetch().then(async result => {
        if (!result.isError) {
          if (result.data?.focus.phase === "recovery_break") {
            chime();
            notify("Рабочий интервал завершён.");
          }
          await refresh();
        }
      });
    }
  }, [session?.id, phase, seconds, busy]);
  return (
    <Context.Provider
      value={{
        selectedTask,
        chooseTask,
        requestStart: (task = selectedTask, onStarted) => {
          if (!busy && !session) setConfirmation({ task, onStarted });
        },
        canCancel:
          !!session &&
          !!state?.cancel_until &&
          serverNow < Date.parse(state.cancel_until),
        cancel: async () => {
          if (session && (await perform(`/pomodoros/${session.id}/cancel`)))
            notify("Сессия отменена. Задача и накопленный опыт сохранены.");
        },
        session,
        seconds,
        phase,
        busy: busy || query.isPending,
        error: error || presenceError || (query.isError ? errorText(query.error) : ""),
        breakId: breakIdentity(state),
        checkBreak: async (expectedId) => {
          const result = await query.refetch();
          const fresh = result.data?.focus;
          return !result.isError && !!fresh?.phase_ends_at &&
            breakIdentity(fresh) === expectedId &&
            Date.parse(fresh.phase_ends_at) > Date.parse(fresh.server_now) + Math.max(0, Date.now() - result.dataUpdatedAt);
        },
        start: async (taskId) => { await start(taskId); },
        stop,
        pause,
        resume,
        finishRest: () => {
          void perform("/me/focus/rest/finish");
        },
        retry: () => {
          setError("");
          void query.refetch().then(async result => {
            if (!result.isError) await refresh();
          });
        },
      }}
    >
      {children}
      <Sheet
        open={!!confirmation}
        onClose={() => {
          if (!busy) setConfirmation(null);
        }}
        title="Начать 25 минут фокуса?"
        description={
          confirmation?.task?.title || "Свободная сессия без привязки к задаче."
        }
        wide
      >
        <div className={u.confirmation}>
          <p>
            В первые 30 секунд можно отменить случайный старт.
            При выходе из аккаунта сессия прервётся без награды. Закрытие приложения или потеря связи на минуту также прервёт сессию. Накопленный опыт сохраняется.
          </p>
          {error && <p role="alert">{error}</p>}
          <div className={u.confirmationActions}>
            <Button
              disabled={busy || !!session}
              onClick={async () => {
                if (await start(confirmation?.task?.id)) {
                  confirmation?.onStarted?.();
                  setConfirmation(null);
                }
              }}
            >
              Начать сессию
            </Button>
            <Button quiet disabled={busy} onClick={() => setConfirmation(null)}>
              Пока не начинать
            </Button>
          </div>
        </div>
      </Sheet>
    </Context.Provider>
  );
}
