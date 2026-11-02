import { Bell, CheckCircle2, Timer } from "lucide-react";
import type { ReactNode } from "react";
import { Link, NavLink } from "react-router-dom";
import { Brand } from "../../components/ui";
import s from "./Landing.module.css";

const tasks = [
  ["Подготовить план проекта", "Работа · 12:00"],
  ["Записаться к врачу", "Личное · 15:00"],
  ["Прочитать 10 страниц", "Личное · 18:00"],
];

export function PublicLayout({ children }: { children: ReactNode }) {
  return (
    <div className={s.page}>
      <header className={s.header}>
        <div className={s.headerInner}>
          <Brand />
          <nav className={s.navigation} aria-label="Основная навигация">
            <NavLink to="/features">Возможности</NavLink>
            <NavLink to="/pricing">Тарифы</NavLink>
          </nav>
          <div className={s.headerActions}>
            <Link to="/login">Войти</Link>
            <Link className={s.button} to="/register">
              Начать бесплатно
            </Link>
          </div>
        </div>
      </header>
      <main id="main">{children}</main>
      <footer className={s.footer}>
        <div className={s.footerInner}>
          <Brand />
          <nav aria-label="Навигация в подвале">
            <Link to="/features">Возможности</Link>
            <Link to="/pricing">Тарифы</Link>
            <a href="/policy.html">Конфиденциальность</a>
            <a href="/offer.html">Оферта</a>
          </nav>
        </div>
        <div className={s.copyright}>
          © 2026 ToDo Notificator. Все права защищены.
        </div>
      </footer>
    </div>
  );
}

export function Landing() {
  return (
    <PublicLayout>
      <section className={`${s.container} ${s.hero}`}>
        <div className={s.heroCopy}>
          <h1>
            Задачи на день.
            <br />
            Фокус на 25 минут.
          </h1>
          <p>
            Собери дела в список, выбери задачу для фокуса и настрой
            email-напоминания о сроках.
          </p>
          <Link className={s.button} to="/register">
            Начать бесплатно
          </Link>
          <small>Premium можно подключить позже.</small>
        </div>
        <figure className={s.preview}>
          <figcaption>Пример задач и фокуса</figcaption>
          <div className={s.previewHeader}>
            <strong>Сегодня</strong>
            <span>3 задачи</span>
          </div>
          <div className={s.taskList}>
            {tasks.map(([title, info], index) => (
              <div className={s.task} key={title}>
                <span className={s.checkbox} aria-hidden="true" />
                <div>
                  <div>{title}</div>
                  <small>{info}</small>
                  {index === 0 && (
                    <span className={s.reminder}>
                      <Bell size={13} aria-hidden="true" /> За 30 минут
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
          <div className={s.focusPreview}>
            <span>
              <Timer size={16} aria-hidden="true" /> Фокус
            </span>
            <strong>25:00</strong>
          </div>
        </figure>
      </section>
      <section className={`${s.container} ${s.section}`}>
        <h2>Что можно делать</h2>
        <div className={s.features}>
          <article>
            <h3>Задачи со сроками</h3>
            <p>Добавляй дела, распределяй их по категориям и указывай сроки.</p>
          </article>
          <article>
            <h3>Фокус на 25 минут</h3>
            <p>
              Запускай таймер на 25 минут для выбранной задачи или без привязки
              к ней.
            </p>
          </article>
          <article>
            <h3>Напоминания по email</h3>
            <p>
              Настраивай письма до срока задачи или в сам срок. Для отправки
              подтверди почту.
            </p>
          </article>
        </div>
      </section>
      <section className={`${s.container} ${s.section}`}>
        <h2>Бесплатный и Premium</h2>
        <p className={s.sectionIntro}>
          Задачи, сроки и фокус доступны на обоих тарифах.
        </p>
        <div className={s.plans}>
          <article className={s.plan}>
            <h3>Бесплатный</h3>
            <p className={s.price}>0 ₽</p>
            <ul>
              <li>
                <CheckCircle2 />
                До 3 категорий
              </li>
              <li>
                <CheckCircle2 />
                До 2 напоминаний на задачу
              </li>
              <li>
                <CheckCircle2 />
                История: до 5 последних событий
              </li>
            </ul>
            <Link className={s.button} to="/register">
              Начать бесплатно
            </Link>
          </article>
          <article className={s.plan}>
            <h3>Premium</h3>
            <p className={s.price}>
              49 ₽ <small>один раз · без подписки</small>
            </p>
            <ul>
              <li>
                <CheckCircle2 />
                Категории без тарифного лимита
              </li>
              <li>
                <CheckCircle2 />
                Напоминания без тарифного лимита на задачу
              </li>
              <li>
                <CheckCircle2 />
                История: все сохранённые события
              </li>
            </ul>
            <Link className={s.outlineButton} to="/pricing#connect-premium">
              Как подключить Premium
            </Link>
          </article>
        </div>
        <p className={s.planNote}>
          Для отправки email-напоминаний нужна подтверждённая почта на любом
          тарифе.
        </p>
      </section>
      <section className={`${s.container} ${s.section} ${s.faq}`}>
        <h2>Вопросы перед началом</h2>
        <div>
          <h3>Нужно ли подтверждать почту сразу?</h3>
          <p>
            Задачи и фокус доступны сразу после регистрации. Настроить
            напоминания можно заранее; для отправки писем нужна подтверждённая
            почта.
          </p>
        </div>
        <div>
          <h3>Когда придёт напоминание?</h3>
          <p>
            Выбери время до срока задачи или в сам срок. Письмо может прийти с
            задержкой.
          </p>
        </div>
        <div>
          <h3>Как подключить Premium?</h3>
          <p>
            После регистрации открой «Аккаунт и настройки» и выбери Premium. Это
            разовая оплата 49 ₽ без подписки. Сумма подтверждается на странице
            оплаты.
          </p>
        </div>
      </section>
      <section className={`${s.container} ${s.cta}`}>
        <div>
          <h2>Добавь первую задачу.</h2>
          <p>Создай бесплатный аккаунт и собери дела на сегодня.</p>
          <Link to="/register">Начать бесплатно</Link>
          <small>Без привязки карты.</small>
        </div>
      </section>
    </PublicLayout>
  );
}
