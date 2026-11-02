import { useEffect, useMemo, useRef, useState } from "react";
import { Crosshair, Orbit, Pause, RotateCcw, ArrowLeft } from "lucide-react";
import { Button } from "../../../components/ui";
import { useFocus } from "../FocusProvider";
import { advance, brakingPoint, createFlight, PHYSICS, ROUTES, speed } from "./physics";
import { approachGuidance } from "./guidance";
import { generateRoute } from "./generator";
import s from "./Docking.module.css";

const controls: Record<string, [number, number]> = {
  ArrowUp: [0, -1], KeyW: [0, -1], ArrowDown: [0, 1], KeyS: [0, 1],
  ArrowLeft: [-1, 0], KeyA: [-1, 0], ArrowRight: [1, 0], KeyD: [1, 0],
};
function clock(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
}
function useDesktop() {
  const [fits, setFits] = useState(() => innerWidth >= 1024 && innerHeight >= 768);
  useEffect(() => {
    const resize = () => setFits(innerWidth >= 1024 && innerHeight >= 768);
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  return fits;
}

export function DockingEntry({ onOpen }: { onOpen: () => void }) {
  const focus = useFocus();
  const desktop = useDesktop();
  if (focus.phase !== "rest" && focus.phase !== "extra-break") return null;
  return (
    <section className={s.invite} aria-label="Стыковка на перерыве">
      <Orbit size={28} aria-hidden="true" />
      <div><span className={s.eyebrow}>СЛУЖЕБНЫЙ ЗОНД / 01</span>
        <h2>Тихий манёвр</h2>
        <p>Разгони зонд, погаси инерцию и пристыкуйся к станции. Около минуты на заход.</p>
        {!desktop && <p>Для управления нужна клавиатура и окно от 1024 × 768.</p>}
      </div>
      <Button onClick={onOpen} disabled={!desktop || focus.busy || !!focus.error || focus.seconds <= 0}>
        Выполнить стыковку
      </Button>
    </section>
  );
}

export function DockingGame({ onClose }: { onClose: () => void }) {
  const focus = useFocus();
  const desktop = useDesktop();
  const [breakId] = useState(focus.breakId);
  const [routeIndex, setRouteIndex] = useState(0);
  const [seed, setSeed] = useState(1);
  const generated = useMemo(() => generateRoute(seed), [seed]);
  const route = routeIndex === ROUTES.length ? generated : ROUTES[routeIndex];
  const [flight, setFlight] = useState(() => createFlight(route));
  const flightRef = useRef(flight);
  const [status, setStatus] = useState<"ready" | "running" | "paused" | "success" | "ended">("ready");
  const statusRef = useRef(status);
  statusRef.current = status;
  const [reason, setReason] = useState("");
  const [checking, setChecking] = useState(false);
  const checkingRef = useRef(false);
  const keys = useRef(new Set<string>());
  const board = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLElement>(null);
  const alive = useRef(true);
  const invalidBreak = focus.breakId !== breakId || focus.seconds <= 0 ||
    (focus.phase !== "rest" && focus.phase !== "extra-break");
  const allowed = !invalidBreak && !focus.error && !focus.busy && desktop;
  const allowedRef = useRef(allowed);
  allowedRef.current = allowed;
  const ended = invalidBreak || status === "ended";

  useEffect(() => {
    alive.current = true;
    surface.current?.focus();
    return () => { alive.current = false; keys.current.clear(); };
  }, []);
  function pause(message: string) {
    keys.current.clear();
    if (statusRef.current !== "running") return;
    setStatus("paused");
    setReason(message);
  }
  useEffect(() => {
    if (invalidBreak) {
      keys.current.clear();
      setStatus(current => current === "success" ? current : "ended");
    } else if (!allowed && status === "running") {
      pause(focus.error ? "Не удалось обновить состояние перерыва." : !desktop
        ? "Для игры нужно окно от 1024 × 768." : "Состояние фокуса обновляется.");
    }
  }, [invalidBreak, allowed, status, desktop, focus.error]);
  useEffect(() => {
    const hidden = () => { if (document.hidden) pause("Игра приостановлена: вкладка скрыта."); };
    const blur = () => pause("Игра приостановлена: окно потеряло фокус.");
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("blur", blur);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("blur", blur);
    };
  }, []);
  useEffect(() => {
    if (status !== "running" || !allowed) return;
    board.current?.focus();
    let previous = performance.now();
    let frameId: number;
    const frame = (now: number) => {
      if (!allowedRef.current || document.hidden) return;
      const dt = (now - previous) / 1000;
      previous = now;
      if (dt > 0.25) {
        pause("Манёвр приостановлен после задержки. Можно продолжить.");
        return;
      }
      const held = keys.current;
      const x = Number(held.has("ArrowRight") || held.has("KeyD")) - Number(held.has("ArrowLeft") || held.has("KeyA"));
      const y = Number(held.has("ArrowDown") || held.has("KeyS")) - Number(held.has("ArrowUp") || held.has("KeyW"));
      const next = advance(flightRef.current, { x, y }, dt, route);
      flightRef.current = next;
      setFlight(next);
      if (next.docked) {
        keys.current.clear();
        setStatus("success");
      } else frameId = requestAnimationFrame(frame);
    };
    frameId = requestAnimationFrame(frame);
    return () => { cancelAnimationFrame(frameId); keys.current.clear(); };
  }, [status, allowed, route]);

  async function start() {
    if (checkingRef.current || !breakId || ended || !desktop || focus.busy) return;
    checkingRef.current = true;
    setChecking(true);
    try {
      const valid = await focus.checkBreak(breakId);
      if (!alive.current) return;
      if (valid && !document.hidden && innerWidth >= 1024 && innerHeight >= 768) {
        keys.current.clear();
        setReason("");
        setStatus("running");
      } else setReason("Перерыв не подтверждён. Проверь состояние или вернись к фокусу.");
    } catch {
      if (alive.current) setReason("Не удалось проверить перерыв. Попробуй снова.");
    } finally {
      checkingRef.current = false;
      if (alive.current) setChecking(false);
    }
  }
  function reset(index = routeIndex, nextSeed = seed) {
    keys.current.clear();
    const initial = createFlight(index === ROUTES.length ? generateRoute(nextSeed) : ROUTES[index]);
    setSeed(nextSeed);
    flightRef.current = initial;
    setFlight(initial);
    setRouteIndex(index);
    setReason("");
    setStatus("ready");
  }
  const velocity = speed(flight);
  const stopPoint = brakingPoint(flight);
  const stopDistance = velocity * velocity / (2 * PHYSICS.acceleration);
  const approach = approachGuidance(flight, route);
  const capturePercent = Math.min(100, Math.round(flight.capture / PHYSICS.captureSeconds * 100));
  const input = [...keys.current].map(key => controls[key]).filter(Boolean);
  const tx = Math.sign(input.reduce((sum, v) => sum + v[0], 0));
  const ty = Math.sign(input.reduce((sum, v) => sum + v[1], 0));
  const success = status === "success";
  const instruction = ended ? "Перерыв закончился или изменился. Манёвр остановлен."
    : focus.error ? "Не удалось обновить состояние перерыва." : reason;

  return (
    <section ref={surface} tabIndex={-1} className={s.game} aria-label="Стыковка">
      <header className={s.header}>
        <div><span className={s.eyebrow}>ОРБИТАЛЬНЫЙ КОМПЛЕКС / СЕКТОР 07</span><h2>Стыковка</h2></div>
        <div className={s.break}><span>{focus.phase === "extra-break" ? "Дополнительный перерыв" : "Отдых после сессии"}</span>
          <strong aria-label="Осталось перерыва">{ended ? "0:00" : clock(focus.seconds)}</strong></div>
        <Button quiet onClick={onClose} aria-label="К фокусу"><ArrowLeft size={16} /> К фокусу</Button>
      </header>
      <div className={s.telemetry}>
        <span>МАРШРУТ <strong>{route.title}</strong></span>
        <span>МАНЁВР <strong data-testid="flight-time">{clock(flight.time)}.{Math.floor(flight.time * 10) % 10}</strong></span>
        <span>КАСАНИЯ <strong>{flight.hits}</strong></span>
        <span>СКОРОСТЬ <strong>{velocity.toFixed(0)} <small>ед/с</small></strong></span>
        <span>ДО ЗАХВАТА <strong>{Math.ceil(approach.distance)} <small>ед</small></strong></span>
      </div>
      <div ref={board} className={s.board} tabIndex={0} role="group" aria-label="Поле стыковки. Стрелки или WASD — тяга, Escape — пауза"
        onBlur={event => {
          if (event.target === event.currentTarget) pause("Игра приостановлена: управление вне поля.");
        }}
        onKeyDown={event => {
          if (event.target !== event.currentTarget || status !== "running" || !allowed) return;
          if (event.code === "Escape") { event.preventDefault(); pause("Манёвр на паузе."); }
          else if (controls[event.code]) { event.preventDefault(); keys.current.add(event.code); }
        }}
        onKeyUp={event => {
          if (event.target === event.currentTarget && controls[event.code]) {
            if (status === "running") event.preventDefault();
            keys.current.delete(event.code);
          }
        }}>
        <svg viewBox="0 0 1000 600" aria-hidden="true">
          <defs>
            <pattern id="docking-grid" width="50" height="50" patternUnits="userSpaceOnUse"><path d="M 50 0 L 0 0 0 50" fill="none" stroke="#7ca7b2" strokeOpacity=".07" /></pattern>
            <pattern id="docking-hull" width="28" height="28" patternUnits="userSpaceOnUse"><path d="M0 28 L28 0" stroke="#90aeba" strokeOpacity=".1" /></pattern>
            <marker id="velocity-tip" markerWidth="5" markerHeight="5" refX="4" refY="2.5" orient="auto"><path d="M0 0 L5 2.5 L0 5" fill="#f5d887" /></marker>
          </defs>
          <rect width="1000" height="600" fill="#0b1720" />
          <rect width="1000" height="600" fill="url(#docking-grid)" />
          {Array.from({ length: 35 }, (_, i) => <circle key={i} cx={(i * 173 + 37) % 980 + 10} cy={(i * 97 + 23) % 580 + 10} r={i % 3 === 0 ? 1.5 : .8} fill="#b1d1dc" opacity={.15 + (i % 4) * .12} />)}
          <rect x="4" y="4" width="992" height="592" rx="8" fill="none" stroke="#52737f" strokeDasharray="5 9" opacity=".5" />
          <text x="28" y="36" className={s.svgLabel}>СЛУЖЕБНАЯ ЗОНА · РУЧНОЕ УПРАВЛЕНИЕ</text>
          {route.obstacles.map((box, i) => <g key={i}>
            <rect {...box} fill="#263c48" stroke="#72919d" strokeWidth="2" />
            <rect {...box} fill="url(#docking-hull)" />
            <path d={`M${box.x + 6} ${box.y + 6}h${box.width - 12}`} stroke="#b0c6cc" opacity=".4" />
          </g>)}
          <g transform={`translate(${route.dock.x} ${route.dock.y})`}>
            <circle r="44" fill="none" stroke="#74d8bd" opacity=".2" strokeDasharray="3 6" />
            <circle r={PHYSICS.captureRadius} fill="#74d8bd" fillOpacity=".08" stroke={velocity <= PHYSICS.dockSpeed ? "#74d8bd" : "#f5d887"} strokeWidth="2" />
            <path d="M-12 0h24M0-12v24" stroke="#74d8bd" opacity=".5" />
            <circle r="37" fill="none" stroke="#a8f5dc" strokeWidth="3" strokeDasharray={`${Math.min(1, flight.capture / PHYSICS.captureSeconds) * 232} 232`} transform="rotate(-90)" />
            <text y="-62" textAnchor="middle" className={s.svgLabel}>УЗЕЛ 07</text>
          </g>
          {status === "running" && velocity > 5 && <g stroke="#f5d887" opacity=".65" fill="none">
            <line x1={flight.x} y1={flight.y} x2={stopPoint.x} y2={stopPoint.y} strokeDasharray="4 5" />
            <circle cx={stopPoint.x} cy={stopPoint.y} r="7" />
          </g>}
          <g className={success ? s.locked : undefined} transform={`translate(${success ? route.dock.x : flight.x} ${success ? route.dock.y : flight.y})`}>
            {velocity > 2 && !success && <line className={s.trail} x2={-flight.vx * .35} y2={-flight.vy * .35} stroke="#83c7d7" strokeWidth="2" opacity=".25" />}
            {velocity > 1 && !success && <line x2={flight.vx * .55} y2={flight.vy * .55} stroke="#f5d887" strokeWidth="1.5" markerEnd="url(#velocity-tip)" />}
            {status === "running" && <g fill="#80d8f0">
              {tx > 0 && <path d="M-9 -3 L-25 0 L-9 3Z" />}{tx < 0 && <path d="M9 -3 L25 0 L9 3Z" />}
              {ty > 0 && <path d="M-3 -9 L0 -25 L3 -9Z" />}{ty < 0 && <path d="M-3 9 L0 25 L3 9Z" />}
            </g>}
            <rect x="-9" y="-7" width="18" height="14" rx="4" fill="#d6e5e8" stroke="#f4fbff" />
            <rect x="-4" y="-4" width="8" height="8" rx="2" fill="#3c8998" />
            <circle cx="6" cy="0" r="2" fill="#b1f5dc" />
            {flight.hits > 0 && <circle key={flight.hits} className={s.impact} r="20" fill="none" stroke="#f5d887" />}
          </g>
          <text x="28" y="572" className={s.svgLabel}>ЗОНД S—01</text>
          <text x="972" y="572" textAnchor="end" className={s.svgLabel}>ДОПУСК ≤ 25 ЕД/С</text>
        </svg>
        {(status !== "running" || ended) && <div className={s.cover}>
          <Crosshair size={26} aria-hidden="true" />
          <h3>{success ? "Стыковка завершена" : ended ? "Манёвр остановлен" : status === "ready" ? "Подготовка к стыковке" : "Манёвр на паузе"}</h3>
          {success ? <p>{route.title} · {flight.time.toFixed(1)} с · Касаний: {flight.hits}</p> :
            <p>{instruction || "Подведи зонд к узлу и удерживай небольшую скорость. Магнитный замок завершит стыковку."}</p>}
          {status === "ready" && !ended && <><div className={s.routes} role="group" aria-label="Маршрут">
            {ROUTES.map((item, i) => <button key={item.title} aria-pressed={i === routeIndex} onClick={() => reset(i)} disabled={checking}>
              <span>0{i + 1}</span>{item.title}
            </button>)}
            <button aria-pressed={routeIndex === ROUTES.length} disabled={checking}
              onClick={() => reset(ROUTES.length)}><span>04</span>Случайный сектор</button>
          </div>
          {routeIndex === ROUTES.length && <form className={s.seed} onSubmit={event => {
            event.preventDefault();
            const value = Number(new FormData(event.currentTarget).get("seed"));
            if (Number.isInteger(value) && value >= 0 && value <= 4294967295) reset(ROUTES.length, value);
          }}>
            <label>Seed <input key={seed} name="seed" type="number" required min="0" max="4294967295" step="1" defaultValue={seed} disabled={checking} /></label>
            <Button quiet disabled={checking} type="submit">Открыть сектор</Button>
            <Button quiet disabled={checking} type="button" onClick={() => reset(ROUTES.length, crypto.getRandomValues(new Uint32Array(1))[0])}>Новый сектор</Button>
          </form>}</>}
          {!ended && !success && <Button disabled={checking || !desktop || focus.busy} onClick={() => void start()}>
            {checking ? "Проверяем перерыв…" : status === "ready" ? "Начать манёвр" : "Продолжить манёвр"}
          </Button>}
          {success && <div className={s.actions}>
            <Button onClick={onClose}>{ended ? "К фокусу" : "Вернуться к отдыху"}</Button>
            {!ended && <Button quiet onClick={() => reset()}>Другой маршрут</Button>}
          </div>}
          {ended && !success && <Button onClick={onClose}>К фокусу</Button>}
        </div>}
      </div>
      <div className={s.footer}>
        <div><strong role="status">{ended ? "Игра недоступна: перерыв завершён или изменился" : status === "running" ? approach.message : success ? "Аппарат закреплён" : instruction || route.description}</strong>
          <div className={s.capture}>
            <progress aria-label="Фиксация зонда" value={capturePercent} max={100} />
            <span>{success ? "Замок закрыт" : `Фиксация: ${capturePercent}% · удержание ${PHYSICS.captureSeconds} с`}</span>
          </div>
          <p><kbd>↑ ↓ ← →</kbd> / <kbd>W A S D</kbd> — тяга. Обратная тяга — торможение. <kbd>Esc</kbd> — пауза.</p>
          <p>Тормозной путь: {stopDistance.toFixed(0)} ед. Пунктир — остановка при полной обратной тяге без столкновений.</p></div>
        {!ended && <div className={s.actions}>
          {status === "running" && <Button quiet onClick={() => pause("Манёвр на паузе.")}><Pause size={16} /> Пауза</Button>}
          <Button quiet disabled={checking} onClick={() => reset()}><RotateCcw size={16} /> Начать заново</Button>
        </div>}
      </div>
    </section>
  );
}
