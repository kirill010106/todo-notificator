import { useRef, useState } from "react";
import { Play, Square, Coffee, Check, ArrowUpRight } from "lucide-react";
import { Link } from "react-router-dom";
import { useApp } from "../../app/context";
import { Button, Heading, Sheet } from "../../components/ui";
import { useFocus } from "./FocusProvider";
import { DockingEntry, DockingGame } from "./docking/Docking";
export {
  FocusProvider,
  useFocus,
  secondsLeft,
  loadActiveSession,
} from "./FocusProvider";
import s from "../../styles/App.module.css";
import u from "./Focus.module.css";
export function FocusPanel({ full = false }: { full?: boolean }) {
  const focus = useFocus();
  const { data } = useApp();
  const [dialog, setDialog] = useState<"result" | "interrupt" | null>(null);
  const onBreak = focus.phase === "extra-break" || focus.phase === "rest";
  const minutes = String(Math.floor(focus.seconds / 60)).padStart(2, "0");
  const remainder = String(focus.seconds % 60).padStart(2, "0");
  const title = [
    ...(focus.selectedTask ? [focus.selectedTask] : []),
    ...(data.tasks || []),
  ].find((task) => task.id === focus.session?.task_id)?.title;
  const finish = async (done: boolean) => {
    if (await focus.stop(done ? "completed" : "abandoned", done))
      setDialog(null);
  };
  return (
    <section className={`${u.panel} ${onBreak ? u.breakPanel : ""}`} aria-label="Таймер фокуса">
      <div className={u.status}>
        <span className={u.badge}>
          {focus.phase === "extra-break"
            ? "Дополнительный перерыв"
            : focus.phase === "rest"
              ? "Отдых после сессии"
              : focus.session ? "Фокус идёт" : "Готов к началу"}
        </span>
        {!full && (
          <Link
            to="/app/focus"
            aria-label="Открыть фокус"
            className={s.iconButton}
          >
            <ArrowUpRight size={18} />
          </Link>
        )}
      </div>
      <div className={u.clock}>
        <span className={u.time}>{minutes}<span className={u.colon}>:</span>{remainder}</span>
      </div>
      {(onBreak || focus.phase === "idle") && (
        <p className={u.description}>
          {focus.phase === "rest"
            ? "Перерыв после завершённой сессии"
            : onBreak ? "Рабочий таймер продолжает идти" : "Можно работать с задачей или без неё"}
        </p>
      )}
      {focus.session && !onBreak && (
        <h2 className={u.taskTitle}>
          {title || (focus.session.task_id ? `Задача №${focus.session.task_id}` : "Свободная сессия")}
        </h2>
      )}
      {full && focus.phase === "idle" && (
        <div className={u.taskChoice}>
          <div>
            <span className={u.label}>Задача для фокуса</span>
            <strong>{focus.selectedTask?.title || "Свободная сессия"}</strong>
          </div>
          <Link className={u.changeTask} to="/app/tasks?pick=focus">
            Выбрать задачу из списка
          </Link>
          {focus.selectedTask && (
            <Button quiet onClick={() => focus.chooseTask(null)}>Без задачи</Button>
          )}
        </div>
      )}
      {focus.canCancel && (
        <Button quiet className={u.cancel} disabled={focus.busy} onClick={() => void focus.cancel()}>
          Отменить случайный старт
        </Button>
      )}
      {focus.error && (
        <p className={s.error} role="alert">
          {focus.error} <button onClick={focus.retry}>Обновить сессию</button>
        </p>
      )}
      {onBreak ? (
        <div className={u.actions}>
          <Button disabled={focus.busy} onClick={focus.resume}>
            <Play size={16} />
            Продолжить работу
          </Button>
          {focus.phase === "rest" && (
            <Button quiet disabled={focus.busy} onClick={focus.finishRest}>
              Закончить отдых
            </Button>
          )}
        </div>
      ) : !focus.session ? (
        <Button className={u.start} disabled={focus.busy} onClick={() => focus.requestStart()}>
          <Play size={16} />
          Начать фокус
        </Button>
      ) : (
        <div className={u.actions}>
          <Button
            disabled={focus.busy || focus.seconds === 0}
            onClick={() => {
              if (focus.session?.task_id) setDialog("result");
              else {
                const eligibleMinutes = (focus.session?.duration_minutes || 25) - 24;
                void focus.stop(
                  focus.seconds <= Math.max(0, eligibleMinutes * 60)
                    ? "completed"
                    : "abandoned",
                  false,
                );
              }
            }}
          >
            <Square size={16} />
            Закончить
          </Button>
          {!focus.session.breaks_used && (
            <Button
              quiet
              disabled={focus.busy || focus.seconds === 0}
              onClick={() => void focus.pause()}
            >
              <Coffee size={16} />
              Перерыв · 5 минут
            </Button>
          )}
        </div>
      )}
      {focus.phase !== "idle" && <p className={u.note}>
        {focus.phase === "extra-break"
          ? "Дополнительный перерыв доступен один раз за сессию. Можно вернуться к работе раньше."
          : focus.phase === "rest"
            ? "После отдыха можно начать следующую сессию. Если готов вернуться сейчас, нажми «Продолжить работу»."
            : focus.session
              ? "Таймер продолжит работать при переходе на другой экран. Один дополнительный перерыв на 5 минут не останавливает рабочее время."
              : "25 минут. Перед запуском можно выбрать задачу или начать без неё."}
      </p>}
      <Sheet
        open={!!dialog}
        onClose={() => {
          if (!focus.busy) setDialog(null);
        }}
        title={
          dialog === "interrupt" ? "Нужна передышка?" : "Задача уже выполнена?"
        }
        description={
          dialog === "interrupt"
            ? "Можно взять один перерыв на 5 минут и вернуться к той же сессии."
            : "Если всё готово — отметь задачу выполненной. Иначе продолжи фокус или сделай паузу."
        }
        wide
      >
        <div className={s.stack}>
          {focus.error && (
            <p className={s.error} role="alert">
              {focus.error}
            </p>
          )}
          {dialog === "result" ? (
            <>
              <Button disabled={focus.busy} onClick={() => void finish(true)}>
                <Check size={16} />
                Да, задача выполнена
              </Button>
              <Button
                quiet
                disabled={focus.busy}
                onClick={async () => {
                  if (await focus.stop("completed", false)) setDialog(null);
                }}
              >
                Завершить фокус, оставить задачу в работе
              </Button>
              <Button
                quiet
                disabled={focus.busy}
                onClick={() => setDialog("interrupt")}
              >
                Нет, хочу прерваться
              </Button>
              <Button
                quiet
                disabled={focus.busy}
                onClick={() => setDialog(null)}
              >
                Продолжить фокус
              </Button>
            </>
          ) : (
            <>
              {!focus.session?.breaks_used && (
                <Button
                  disabled={focus.busy}
                  onClick={async () => {
                    if (await focus.pause()) setDialog(null);
                  }}
                >
                  <Coffee size={16} />
                  Взять перерыв · 5 минут
                </Button>
              )}
              <p className={s.muted}>
                Можно остановиться и вернуться позже. Задача останется в работе,
                накопленный опыт сохранится.
              </p>
              <Button
                quiet
                className={s.danger}
                disabled={focus.busy}
                onClick={() => void finish(false)}
              >
                Остановить сессию
              </Button>
              <Button
                quiet
                disabled={focus.busy}
                onClick={() => setDialog(null)}
              >
                Вернуться к фокусу
              </Button>
            </>
          )}
        </div>
      </Sheet>
    </section>
  );
}
export function FocusPage() {
  const { data } = useApp();
  return <FocusPageContent key={data.user.id} />;
}
function FocusPageContent() {
  const focus = useFocus();
  const [docking, setDocking] = useState(false);
  const entry = useRef<HTMLDivElement>(null);
  function closeDocking() {
    setDocking(false);
    requestAnimationFrame(() => {
      const target = entry.current?.querySelector<HTMLButtonElement>("button:not(:disabled)");
      if (target) target.focus();
      else entry.current?.focus();
    });
  }
  return (
    <div className={u.page}>
      <Heading title="Время для фокуса">25 минут на одно дело</Heading>
      {docking ? <DockingGame onClose={closeDocking} /> : <>
        <FocusPanel full />
        <div ref={entry} tabIndex={-1} aria-label="Мини-игра на перерыве">
          <DockingEntry onOpen={() => setDocking(true)} />
        </div>
      </>}
      {focus.phase === "idle" && <div className={u.rules}>
        <Coffee size={20} aria-hidden="true" />
        <p>После сессии 5 минут отдыха, после четырёх сессий — 15 минут.</p>
      </div>}
    </div>
  );
}
