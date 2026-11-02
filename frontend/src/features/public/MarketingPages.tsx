import { useEffect } from "react";
import { Bell, Check, Clock, Info } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import { PublicLayout } from "./Landing";
import s from "./MarketingPages.module.css";

function TasksPreview() {
  return <div className={s.preview} aria-label="Пример списка задач">
    <div className={s.previewHeading}><strong>Мои задачи</strong><span>3 активных</span><small>Пример интерфейса</small></div>
    {[['Подготовить план проекта', 'Работа · 12:00'], ['Записаться к врачу', 'Личное · 15:00'], ['Прочитать 10 страниц', 'Личное · 18:00']].map(([title, info], i) => <div className={s.task} key={title}><span className={s.checkbox} aria-hidden="true" /><div><strong>{title}</strong><div className={s.taskMeta}>{info} {i === 0 && <span className={s.badge}><Bell size={14} aria-hidden="true" /> За 30 минут</span>}</div></div></div>)}
  </div>;
}
function FocusPreview() {
  return <div className={s.preview}><div className={s.previewHeading}><strong>Фокус-сессия</strong><small>Статичный пример</small></div><div className={s.mock}><small>Выбранная задача</small><strong>Подготовить план проекта</strong></div><div className={`${s.mock} ${s.timer}`}><span><Clock size={16} aria-hidden="true" /> Фокус</span><strong>25:00</strong><small>Для выбранной задачи или без привязки к ней.</small></div></div>;
}
function ReminderPreview() {
  return <div className={s.preview}><div className={s.previewHeading}><strong>Настройка напоминания</strong><small>Пример параметров</small></div><div className={`${s.mock} ${s.selected}`}><strong>За 30 минут до срока</strong><small>Запланировано на 11:30</small></div><div className={s.mock}><strong>В сам срок задачи</strong><small>Запланировано на 12:00</small></div><p className={s.delivery}>Канал доставки: <strong>Email</strong></p></div>;
}
export function FeaturesPage() {
  return <PublicLayout><div className={s.container}>
    <section className={s.hero}><span className={s.eyebrow}>Возможности</span><h1>Меньше держать в голове. Больше делать.</h1><p>Собери задачи, выдели время для фокуса и настрой напоминания о сроках.</p><div className={s.actions}><Link className={s.button} to="/register">Начать бесплатно</Link><Link className={s.outline} to="/pricing">Сравнить тарифы</Link></div></section>
    <section className={s.feature}><div><span className={s.number}>01</span><h2>Задачи со сроками</h2><p>Добавляй дела, распределяй их по категориям и указывай сроки. Отмечай выполненные задачи.</p></div><TasksPreview /></section>
    <section className={`${s.feature} ${s.reverse}`}><div><span className={s.number}>02</span><h2>25 минут на одно дело</h2><p>Запускай таймер на 25 минут для выбранной задачи или работай без привязки к ней.</p></div><FocusPreview /></section>
    <section className={s.feature}><div><span className={s.number}>03</span><h2>Напоминания по email</h2><p>Настраивай письма до срока задачи или в сам срок.</p><p className={s.notice}><Info size={18} aria-hidden="true" /> Для отправки писем подтверди почту. Письмо может прийти с задержкой.</p></div><ReminderPreview /></section>
    <div className={s.planLink}><strong>Задачи, сроки и фокус доступны на обоих тарифах.</strong><Link to="/pricing">Посмотреть тарифы →</Link></div>
    <section className={s.cta}><h2>Начни с одной задачи</h2><p>Создай бесплатный аккаунт и собери дела на сегодня.</p><Link to="/register">Начать бесплатно</Link><small>Без привязки карты.</small></section>
  </div></PublicLayout>;
}

const free = ["До 3 категорий", "До 2 напоминаний на задачу", "История: до 5 последних событий"];
const premium = ["Категории без тарифного лимита", "Напоминания без тарифного лимита на задачу", "История: все сохранённые события"];
const comparison = [
  ["Задачи и сроки", "Есть", "Есть"], ["Фокус 25 минут", "Есть", "Есть"],
  ["Категории", "До 3", "Без тарифного лимита"], ["Напоминания на задачу", "До 2", "Без тарифного лимита"],
  ["Доступная история", "До 5 последних событий", "Все сохранённые события"],
];
function Plan({ isPremium }: { isPremium?: boolean }) {
  return <article className={`${s.plan} ${isPremium ? s.premium : ""}`}><div><h2>{isPremium ? "Premium" : "Бесплатный"}</h2><p>{isPremium ? "Больше места для твоих планов" : "Для повседневных задач"}</p><div className={s.price}>{isPremium ? "49 ₽" : "0 ₽"} {isPremium && <small>один раз · без подписки</small>}</div><ul>{(isPremium ? premium : free).map(item => <li key={item}><Check size={19} aria-hidden="true" />{item}</li>)}</ul></div>{isPremium ? <a className={s.outline} href="#connect-premium">Как подключить Premium</a> : <Link className={s.button} to="/register">Начать бесплатно</Link>}</article>;
}
export function PricingPage() {
  const { hash } = useLocation();
  useEffect(() => {
    if (hash === "#connect-premium") document.getElementById("connect-premium")?.scrollIntoView?.();
  }, [hash]);
  return <PublicLayout><div className={s.container}>
    <section className={s.hero}><span className={s.eyebrow}>Тарифы</span><h1>Начни бесплатно. Расширь возможности, когда понадобится.</h1><p>Задачи, сроки и фокус на 25 минут доступны на обоих тарифах.</p></section>
    <section aria-label="Тарифы"><div className={s.plans}><Plan /><Plan isPremium /></div><p className={s.sharedNotice}><Info size={18} aria-hidden="true" /> Для отправки email-напоминаний нужна подтверждённая почта на любом тарифе.</p></section>
    <section className={s.compare}><h2>Сравни детали</h2><table><thead><tr><th scope="col">Возможность</th><th scope="col">Бесплатный</th><th scope="col">Premium</th></tr></thead><tbody>{comparison.map(([name, basic, paid]) => <tr key={name}><th scope="row">{name}</th><td data-label="Бесплатный">{basic}</td><td data-label="Premium">{paid}</td></tr>)}</tbody></table></section>
    <section className={s.connect} id="connect-premium"><span className={s.eyebrow}>Подключение</span><h2>Как подключить Premium</h2><p>Три шага в приложении.</p><ol><li><strong>Создай аккаунт</strong><span>Регистрация по email без привязки карты.</span></li><li><strong>Открой «Аккаунт и настройки»</strong><span>Перейди в раздел настроек.</span></li><li><strong>Выбери Premium и оплати</strong><span>Подключи Premium разовой оплатой.</span></li></ol><div className={s.connectActions}><p>Разовая оплата 49 ₽. Сумма подтверждается на странице оплаты.</p><Link className={s.button} to="/register">Создать аккаунт</Link><Link to="/login">Уже есть аккаунт? Войти</Link></div></section>
    <section className={s.faq}><h2>Частые вопросы</h2><div><article><h3>Это подписка?</h3><p>Нет, Premium подключается разовой оплатой.</p></article><article><h3>Нужен ли Premium для задач и фокуса?</h3><p>Нет, они доступны на бесплатном тарифе.</p></article><article><h3>Нужно ли подтверждать почту?</h3><p>Для отправки email-напоминаний — да, на любом тарифе.</p></article></div></section>
  </div></PublicLayout>;
}
