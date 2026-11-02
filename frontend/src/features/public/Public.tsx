import { useEffect, useRef, useState } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { ArrowUpRight } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import {
  api,
  errorText,
  hasSession,
  json,
  saveTokens,
  refreshAccess,
} from "../../lib/api";
import { Brand, Button, State } from "../../components/ui";
import s from "../../styles/App.module.css";

export function AuthPage({ register = false }: { register?: boolean }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [displayName, setDisplayName] = useState("");
  const completingAuth = useRef(false);
  const navigate = useNavigate();
  const client = useQueryClient();
  if (hasSession() && !completingAuth.current)
    return <Navigate to="/app/today" replace />;
  return (
    <div className={s.authPage}>
      <aside className={s.authAside}>
        <Brand />
        <div>
          <span className={s.eyebrow}>В СВОЁМ ТЕМПЕ</span>
          <h1>
            Для дел.
            <br />
            Для планов.
            <br />
            <em>Для себя.</em>
          </h1>
          <p>
            Немного порядка в делах —<br />
            чуть больше свободы в жизни.
          </p>
        </div>
        <small>ToDo Notificator · Твоё пространство фокуса</small>
      </aside>
      <main className={s.authMain}>
        <div className={s.mobileBrand}>
          <Brand />
        </div>
        <form
          className={s.authForm}
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError("");
            try {
              const result = await api<{
                access_token: string;
                refresh_token: string;
              }>(
                register ? "/register" : "/login",
                {
                  method: "POST",
                  body: json({
                    email,
                    password,
                    ...(register ? { display_name: displayName } : {}),
                  }),
                },
                false,
              );
              completingAuth.current = true;
              client.clear();
              saveTokens(result);
              localStorage.setItem("user_email", email);
              navigate("/app/today", {
                replace: true,
                state: register ? { registered: true } : undefined,
              });
            } catch (err) {
              setError(errorText(err));
            } finally {
              setBusy(false);
            }
          }}
        >
          <span className={s.eyebrow}>
            {register ? "НАЧАЛО ЧЕГО-ТО ХОРОШЕГО" : "РАДЫ ВИДЕТЬ ТЕБЯ СНОВА"}
          </span>
          <h1>{register ? "Место для твоих планов." : "С возвращением."}</h1>
          <p>
            {register
              ? "Создай аккаунт и освободи голову для важного."
              : "Твои задачи и немного спокойствия уже здесь."}
          </p>
          {register && (
            <label className={s.field}>
              Отображаемое имя (необязательно)
              <input
                autoComplete="nickname"
                maxLength={80}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
              />
            </label>
          )}
          <label className={s.field}>
            Email
            <input
              required
              type="email"
              autoComplete="email"
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </label>
          <label className={s.field}>
            Пароль
            <input
              required
              type="password"
              minLength={8}
              maxLength={72}
              autoComplete={register ? "new-password" : "current-password"}
              placeholder="Не менее 8 символов"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          {!register && (
            <Link className={s.textLink} to="/forgot-password">
              Забыли пароль?
            </Link>
          )}
          {register && (
            <label className={s.consent}>
              <input
                required
                type="checkbox"
                checked={accepted}
                onChange={(e) => setAccepted(e.target.checked)}
              />
              <span>
                Принимаю{" "}
                <a href="/offer.html" target="_blank" rel="noreferrer">
                  оферту
                </a>{" "}
                и{" "}
                <a href="/policy.html" target="_blank" rel="noreferrer">
                  политику конфиденциальности
                </a>
                .
              </span>
            </label>
          )}
          {error && (
            <p role="alert" className={s.error}>
              {error}
            </p>
          )}
          <Button disabled={busy || (register && !accepted)}>
            {busy ? "Подожди немного…" : register ? "Создать аккаунт" : "Войти"}
            <ArrowUpRight size={17} />
          </Button>
          <p className={s.authSwitch}>
            {register ? "Уже есть аккаунт?" : "Первый раз здесь?"}{" "}
            <Link to={register ? "/login" : "/register"}>
              {register ? "Войти" : "Создать аккаунт"}
            </Link>
          </p>
        </form>
      </main>
    </div>
  );
}
export function Verification({ token }: { token: string }) {
  const client = useQueryClient();
  const [state, setState] = useState<"loading" | "success" | "error">(
    "loading",
  );
  const [message, setMessage] = useState("");
  const started = useRef(false);
  const verify = async () => {
    setState("loading");
    try {
      await api(`/verify?token=${encodeURIComponent(token)}`, {}, false);
      setState("success");
      history.replaceState(null, "", location.pathname);
      if (hasSession()) {
        try {
          await refreshAccess();
          await client.invalidateQueries({ queryKey: ["bootstrap"] });
        } catch {
          setMessage(
            "Email подтверждён. Если напоминания недоступны, войди заново.",
          );
        }
      }
    } catch (e) {
      setMessage(errorText(e));
      setState("error");
    }
  };
  useEffect(() => {
    if (!started.current) {
      started.current = true;
      void verify();
    }
  }, []);
  return (
    <div className={s.verification}>
      <Brand />
      <State
        loading={state === "loading"}
        title={
          state === "loading"
            ? "Подтверждаем email…"
            : state === "success"
              ? "Email подтверждён"
              : "Не удалось подтвердить email"
        }
        retry={state === "error" ? () => void verify() : undefined}
      >
        {state === "success"
          ? "Теперь важные напоминания будут приходить на почту."
          : message}
      </State>
      {state !== "loading" && (
        <Link
          className={s.button}
          to={hasSession() ? "/app/account" : "/login"}
        >
          Продолжить <ArrowUpRight size={16} />
        </Link>
      )}
    </div>
  );
}
