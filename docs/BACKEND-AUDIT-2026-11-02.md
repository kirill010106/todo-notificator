# Комплексный аудит Backend-части ToDo Notificator

**Дата аудита:** 02 ноября 2026 года  
**Область проверки:** Все компоненты репозитория за исключением клиентской части `frontend/`:
- `backend/` (HTTP API на chi, авторизация, задачи, фокус, геймификация, платежи, миграции, хранилище PostgreSQL)
- `activity-logger/` (микросервис истории активности, gRPC, MongoDB)
- `notifiers/email/` (сервис SMTP-уведомлений, воркеры outbox, webhook планировщика)
- `notifiers/shared/` (модели, scheduler, хранилище PostgreSQL)
- `notifiers/telegram-bot/` (заготовка бота)
- Инфраструктура, скрипты, развертывание (`docker-compose.yml`, `ansible/`, `scripts/`, `.github/workflows/`)

**Методология:** Статический анализ актуального исходного кода (HEAD), трассировка реальных маршрутов из `router.go`, проверка моделей и ограничений БД, анализ контрактов API (`docs/openapi.yaml`), запуск изолированных юнит-тестов модулей Go и Python-скриптов. В соответствии с правилами проекта, реальные платежи, SMTP-отправка и нагрузка на продакшен-стенд не производились.

---

## 1. Сводная матрица проблем

| Категория | Всего выявлено | P1 (Высокий) | P2 (Средний) | P3 (Низкий / Техдолг) |
|---|---|---|---|---|
| **Безопасность (Security)** | 5 | 1 | 2 | 2 |
| **Баги и логические ошибки (Bugs)** | 6 | 0 | 3 | 3 |
| **Технический долг (Tech Debt)** | 6 | 0 | 1 | 5 |
| **Недоделки и заброшенный код (Unfinished)** | 5 | 0 | 2 | 3 |
| **ИТОГО** | **22** | **1** | **8** | **13** |

---

## 2. Безопасность и эксплуатационные риски

### S-1. Хранение токенов верификации email в открытом виде в БД (P1)
- **Актуальное место:** [`backend/internal/storage/postgres/account.go:52`](file:///backend/internal/storage/postgres/account.go#L52), [`backend/internal/storage/postgres/account.go:244`](file:///backend/internal/storage/postgres/account.go#L244), [`backend/migrations/00012_email_verification.sql`](file:///backend/migrations/00012_email_verification.sql).
- **Описание проблемы:** В отличие от `refresh_tokens` (где после миграции 00026 сохраняется только `SHA-256`) и `password_reset_tokens` (где после миграции 00025 сохраняется `ResetTokenHash(token)`), токены верификации почты записываются в таблицу `email_verification_tokens` в **открытом виде**:
  ```sql
  INSERT INTO email_verification_tokens(user_id,email,token,expires_at) VALUES($1,$2,$3,CURRENT_TIMESTAMP+INTERVAL '24 hours')
  ```
  При проверке ссылки `GET /api/v1/verify?token=...` поиск выполняется прямым сравнением:
  ```sql
  SELECT user_id FROM email_verification_tokens WHERE token=$1
  ```
- **Последствия и условия:** В случае компрометации дампа базы данных или несанкционированного доступа на чтение к PostgreSQL злоумышленник получает действующие токены подтверждения всех аккаунтов и может активировать учетные записи без доступа к почтовым ящикам пользователей.
- **Рекомендация:** Хранить в таблице `email_verification_tokens` хеш `SHA-256` токена. В исходящей очереди `verification_email_outbox` очищать открытый токен сразу после успешной отправки или отмены письма (аналогично механизму `password_reset_outbox`).

### S-2. Отсутствие ограничения размера тела запроса (MaxBytesReader) на эндпоинтах (P2)
- **Актуальное место:**
  1. [`backend/internal/http-server/handlers/tasks/bulk/bulk.go:83`](file:///backend/internal/http-server/handlers/tasks/bulk/bulk.go#L83) (`NewDelete`): чтение `render.DecodeJSON(r.Body, &req)`.
  2. [`backend/internal/http-server/handlers/categories/create/create.go:55`](file:///backend/internal/http-server/handlers/categories/create/create.go#L55): чтение `render.DecodeJSON(r.Body, &req)`.
  3. [`backend/internal/http-server/handlers/categories/update/update.go:53`](file:///backend/internal/http-server/handlers/categories/update/update.go#L53): чтение `render.DecodeJSON(r.Body, &req)`.
  4. [`backend/internal/http-server/handlers/payments/webhook/webhook.go:84`](file:///backend/internal/http-server/handlers/payments/webhook/webhook.go#L84): чтение `json.NewDecoder(r.Body).Decode(&event)`.
- **Описание проблемы:** Эндпоинты авторизации (`login`, `refresh`, `account`) защищены лимитом 4096 байт, а команды под middleware `Operation` ограничены 1 МиБ. Однако эндпоинты `POST /tasks/bulk-delete`, `POST /categories`, `PATCH /categories/{id}` и `POST /webhooks/yookassa` декодируют входящий поток `r.Body` без предварительного ограничения размера через `http.MaxBytesReader` или `io.LimitReader`.
- **Последствия и условия:** Аутентифицированный пользователь (или источник с разрешенного IP в случае webhook) может передать многомегабайтный JSON payload, вызывая неконтролируемое выделение памяти парсером JSON вплоть до исчерпания RAM.
- **Рекомендация:** Обернуть `r.Body` во всех хендлерах в `http.MaxBytesReader(w, r.Body, maxBytes)` (например, 64 КиБ для категорий и webhook, 1 МиБ для bulk-операций) с возвратом HTTP 413.

### S-3. Утечка чувствительных данных пользователей в логи activity-logger (P2)
- **Актуальное место:** [`activity-logger/cmd/main.go:43`](file:///activity-logger/cmd/main.go#L43) и [`backend/internal/http-server/handlers/account/account.go:118`](file:///backend/internal/http-server/handlers/account/account.go#L118).
- **Описание проблемы:** При обработке входящего gRPC-запроса микросервис `activity-logger` логирует полное содержимое полезной нагрузки:
  ```go
  log.Printf("Received event: UserID=%d Action=%s EntityID=%d JSON=%s\n",
      req.GetUserId(), req.GetAction(), req.GetEntityId(), req.GetDetailsJson())
  ```
  При регистрации пользователя хендлер аккаунта отправляет событие:
  ```go
  h.Events.LogEvent(u.ID, "USER_REGISTERED", u.ID, map[string]any{"email": u.Email})
  ```
- **Последствия и условия:** Адреса электронной почты пользователей и произвольные метаданные открытым текстом пишутся в стандартный вывод контейнера Docker и сохраняются в неструктурированных системных журналах.
- **Рекомендация:** Исключить логирование сырого `req.GetDetailsJson()`; логировать только мета-атрибуты события (`UserID`, `Action`, `EntityID`), либо маскировать PII (email, токены).

### S-4. Отсутствие таймаута на запись (WriteTimeout) у главного HTTP-сервера backend (P3)
- **Актуальное место:** [`backend/cmd/main.go:155-161`](file:///backend/cmd/main.go#L155-L161).
- **Описание проблемы:** Конфигурация сервера инициализирует:
  ```go
  srv := &http.Server{
      Addr:              cfg.Address,
      Handler:           appRouter,
      ReadTimeout:       cfg.Timeout,
      ReadHeaderTimeout: 3 * time.Second,
      IdleTimeout:       cfg.IdleTimeout,
  }
  ```
  Параметр `WriteTimeout` не задан (по умолчанию равен 0 — бесконечное ожидание).
- **Компенсирующие меры и условия:** В production backend развернут во внутренней сети Docker за reverse proxy Traefik (`docker-compose.yml`), порт `8082` не опубликован наружу. Traefik самостоятельно контролирует клиентские таймауты и буферизует ответы, поэтому прямой риск Slowloris из публичной сети нивелирован. Это классифицируется как эксплуатационный риск/техдолг (**P3**), а не высокий риск доступности.
- **Рекомендация:** Задать явный внутренний `WriteTimeout: cfg.Timeout + 5*time.Second` во избежание зависания горутин при локальных сетевых сбоях.

### S-5. Глобальный неизменяемый CORS wildcard в Router (P3)
- **Актуальное место:** [`backend/internal/http-server/router/router.go:94`](file:///backend/internal/http-server/router/router.go#L94).
- **Описание проблемы:** Правила CORS жестко зашиты в код: `AllowedOrigins: []string{"*"}`. В `backend/internal/config/config.go` и `prod.yaml` отсутствуют параметры для настройки разрешенных origins.
- **Последствия:** Любой сторонний веб-сайт в браузере может слать AJAX-запросы к API (хотя передача cookies отключена, Bearer JWT токен может быть передан, если стороннее приложение скомпрометировано). Невозможно ограничить источники только доверенным клиентским доменом `https://todo.chkpnk.ru`.
- **Рекомендация:** Вынести список `allowed_origins` в конфигурацию `config.yaml` и переменные окружения, валидируя их на старте приложения.

---

## 3. Баги, логические дефекты и граничные случаи

### B-1. Несоответствие валидатора Go и схемы PostgreSQL для имени категории (HTTP 500 вместо 400) (P2)
- **Актуальное место:** [`backend/internal/http-server/handlers/categories/create/create.go:21`](file:///backend/internal/http-server/handlers/categories/create/create.go#L21), [`backend/internal/http-server/handlers/categories/update/update.go:22`](file:///backend/internal/http-server/handlers/categories/update/update.go#L22), [`backend/migrations/00005_add_categories_table.sql:5`](file:///backend/migrations/00005_add_categories_table.sql#L5).
- **Описание проблемы:** В PostgreSQL столбец `categories.name` имеет тип `VARCHAR(64) NOT NULL`.
  При создании категории (`create.Request`) валидатор проверяет только `validate:"required"`, отсутствуют ограничения длины (`max=64`).
  При обновлении категории (`update.Request`) валидация отсутствует полностью.
- **Воспроизведение:** Отправка `POST /api/v1/categories` или `PATCH /api/v1/categories/{id}` с `name` длиной 65 символов.
- **Наблюдаемый результат:** Валидатор Go пропускает запрос; запрос падает на уровне СУБД с ошибкой `pq: value too long for type character varying(64)`; хендлер логирует ошибку и возвращает клиенту `HTTP 500 Internal Server Error` вместо `400 Bad Request`.
- **Рекомендация:** Добавить в DTO тег `validate:"required,min=1,max=64"` и проверку обрезки пробелов.

### B-2. Потенциальное превышение лимита параметров Postgres и неэффективность в BulkDeleteTasks (P2)
- **Актуальное место:** [`backend/internal/storage/postgres/postgres.go:244-253`](file:///backend/internal/storage/postgres/postgres.go#L244-L253).
- **Описание проблемы:** Метод `BulkDeleteTasks` динамически строит плейсхолдеры для каждого переданного ID:
  ```go
  placeholders := make([]string, len(taskIDs))
  args := make([]any, 0, len(taskIDs)+1)
  for i, id := range taskIDs {
      placeholders[i] = fmt.Sprintf("$%d", i+2)
      args = append(args, id)
  }
  query := fmt.Sprintf(`DELETE FROM tasks WHERE user_id = $1 AND id IN (%s)`, strings.Join(placeholders, ", "))
  ```
- **Последствия и условия:** В PostgreSQL максимальное число параметров в запросе составляет 65535. При передаче более 65534 ID запрос завершится аварийной ошибкой драйвера. Кроме того, динамическое форматирование строки запроса и создание срезов `any` создает существенную нагрузку на GC.
- **Рекомендация:** Ограничить в хендлере `bulk-delete` максимальный размер пачки (например, до 100 или 500 ID), а в SQL перейти на передачу среза через массив: `WHERE user_id = $1 AND id = ANY($2::bigint[])`.

### B-3. Неограниченный синхронный обход ожидающих платежей в `POST /payments/sync` (P2)
- **Актуальное место:** [`backend/internal/storage/postgres/payment.go:115`](file:///backend/internal/storage/postgres/payment.go#L115), [`backend/internal/http-server/handlers/payments/sync/sync.go:82-121`](file:///backend/internal/http-server/handlers/payments/sync/sync.go#L82-L121).
- **Описание проблемы:** Метод `GetPendingPayments` выбирает **все** платежи со статусом `pending` без `LIMIT`:
  ```sql
  SELECT yookassa_payment_id FROM payments WHERE user_id=$1 AND status=$2 ORDER BY created_at DESC,id DESC
  ```
  В цикле обработчик `sync` выполняет сетевые HTTP-запросы `finder.FindPayment(r.Context(), paymentID)` к API YooKassa **последовательно** для каждого платежа.
- **Последствия и условия:** Если у пользователя накопилось несколько десятков незавершенных попыток оплаты, обработчик гарантированно исчерпает контекстный таймаут запроса (в prod `timeout: 4s`), вернув клиенту 504 / 502, и создаст чрезмерную нагрузку на внешний платежный шлюз.
- **Рекомендация:** Ограничить выборку `GetPendingPayments` последними 3–5 платежами (`LIMIT 5`), либо проверять только платежи за последние 24–48 часов.

### B-4. Несогласованность событий activity-logger при массовых операциях (P3)
- **Актуальное место:** [`backend/internal/http-server/handlers/tasks/bulk/bulk.go:73`](file:///backend/internal/http-server/handlers/tasks/bulk/bulk.go#L73) и [`backend/internal/http-server/handlers/tasks/delete/delete.go:65`](file:///backend/internal/http-server/handlers/tasks/delete/delete.go#L65).
- **Описание проблемы:** Одиночное удаление задачи `DELETE /tasks/{id}` логирует событие `TASK_DELETED` в `activity-logger`. В то же время конструктор `NewDelete` для `POST /tasks/bulk-delete` вообще не принимает зависимость `EventLogger`, и массовое удаление задач не отражается в истории активности пользователя.
- **Рекомендация:** Передать `EventLogger` в `bulk.NewDelete` и логировать факт массового удаления задач.

### B-5. Вызов `os.Exit(1)` при сбое остановки сервера обходит отложенные `defer` (P3)
- **Актуальное место:** [`backend/cmd/main.go:186`](file:///backend/cmd/main.go#L186).
- **Описание проблемы:** В блоке graceful shutdown:
  ```go
  if err := srv.Shutdown(ctx); err != nil {
      appLog.Error("forced shutdown", sl.Err(err))
      os.Exit(1)
  }
  ```
  В Go вызов `os.Exit()` немедленно завершает процесс операционной системы, не выполняя функции из стека `defer`. В результате `defer storage.Close()` и `defer loggerClient.Close()` не отрабатывают, оставляя незакрытые дескрипторы и неочищенные очереди.
- **Рекомендация:** Использовать возврат ошибки из функции `run() error` в `main()`, чтобы завершение происходило естественным выходом из функции после всех `defer`.

### B-6. Нагрузочный генератор `scripts/loadtest/main.go` моментально блокируется Rate Limiter (P3)
- **Актуальное место:** [`scripts/loadtest/main.go:68-81`](file:///scripts/loadtest/main.go#L68-L81).
- **Описание проблемы:** Скрипт в цикле шлет `POST /api/v1/register` и `POST /api/v1/login`. В `router.go:144-147` на оба этих пути наложен строгий лимит `loginLimit = ratelimit.IP(20)` (20 запросов в минуту с одного IP). Скрипт запускает 10 параллельных воркеров без задержек и пейсинга, в результате чего через 1 секунду все запросы начинают возвращать `429 Too Many Requests`. Скрипт не умеет работать в авторизованном режиме существующими тестовыми пользователями и засоряет БД и очередь `verification_email_outbox`.
- **Рекомендация:** Модернизировать нагрузочный скрипт согласно плану `docs/PRODUCTION-SECURITY-AND-LOAD-TEST-PLAN-2026-10-27.md`: разделить регистрацию и сценарии чтения/записи, добавить задержки (pacing), авторизацию под существующими тестовыми аккаунтами.

---

## 4. Архитектурный и технический долг

### T-1. Архитектурное смешение обязанностей (God-пакет `storage/postgres`) (P2)
- **Актуальное место:** [`backend/internal/storage/postgres/`](file:///backend/internal/storage/postgres/) (`actions.go`, `postgres.go`, `focus.go`, `operations.go`, `shop.go`).
- **Описание проблемы:** Пакет хранения выполняет несвойственные ему роли:
  - Формирование доменных правил начисления XP, монет и серии дней.
  - Калькуляция рангов и игровых уровней.
  - Управление жизненным циклом сессий и перерывов Pomodoro.
  - Сборка итогового HTTP-ответа и упаковка в JSON.
  - Прямое выполнение HTTP-обработчиков внутри транзакции через `httptest.NewRecorder` (`operations.go:51`).
- **Последствия:** Невозможность протестировать бизнес-логику в изоляции от PostgreSQL; высокое зацепление (coupling) транспортного и прикладного слоев.
- **Рекомендация:** Поэтапное выделение слоя сценариев (`internal/application/`) и доменных сервисов, как сформулировано в `CLEAN-ARCHITECTURE-ASSESSMENT-2026-10-21.md`.

### T-2. Хранение кошелька магазина `reward_wallets` в виде ненормализованного JSON-блока (P3)
- **Актуальное место:** [`backend/internal/storage/postgres/shop.go:18-36`](file:///backend/internal/storage/postgres/shop.go#L18-L36), [`backend/migrations/00022_server_rewards.sql`](file:///backend/migrations/00022_server_rewards.sql).
- **Описание проблемы:** Вся сущность кошелька (баланс, список купленных тем, кастомные пользовательские награды, активные настройки) хранится как единая JSON-строка в колонке `data JSONB`.
  Каждое действие (`create_personal`, `redeem_personal`, `buy`, `equip`) десериализует весь JSON целиком в структуру Go, модифицирует срез в памяти и перезаписывает всю строку целиком через `ON CONFLICT(user_id) DO UPDATE SET data=excluded.data`.
- **Последствия:** Отсутствие реляционной целостности, невозможность построения эффективных внешних ключей и индексов по конкретным предметам или наградам.
- **Рекомендация:** Нормализовать схему при следующем расширении магазина: вынести `user_inventory` и `personal_rewards` в отдельные таблицы с внешними ключами.

### T-3. Историческая неоднородность типов идентификаторов (INTEGER vs BIGINT) (P3)
- **Актуальное место:** Таблицы `users.id` (`SERIAL`, 4 байта) и `tasks.id` (`SERIAL`, 4 байта) против `refresh_tokens.user_id` (`BIGINT`, 8 байт), `task_reminders.id` (`BIGSERIAL`, 8 байт), `pomodoro_sessions.id` (`BIGSERIAL`, 8 байт).
- **Описание проблемы:** На ранних этапах проекта использовались 32-битные `SERIAL`. Позже был осуществлен частичный переход на `BIGINT`. Связи FK между `INTEGER` и `BIGINT` поддерживаются PostgreSQL, но создают несогласованность типов и потенциальный риск переполнения последовательностей `SERIAL` при длительной эксплуатации.
- **Рекомендация:** При планировании мажорного обновления схемы привести все первичные и внешние ключи к единому типу `BIGINT` (`BIGSERIAL`).

### T-4. Забытая конфигурация `retries_count` для Activity Logger (P3)
- **Актуальное место:** [`backend/internal/config/config.go:41`](file:///backend/internal/config/config.go#L41), [`backend/config/local.yaml:15`](file:///backend/config/local.yaml#L15), [`backend/clients/activitylogger/activitylogger.go`](file:///backend/clients/activitylogger/activitylogger.go).
- **Описание проблемы:** В структуре конфигурации объявлено поле `RetriesCount int yaml:"retries_count" env-default:"3"`. При этом клиент `activitylogger.New` принимает только `timeout` и соединение, а параметр `RetriesCount` нигде не используется и не передается в логику очереди `queue.go`.
- **Рекомендация:** Либо внедрить логику повторных попыток на уровне клиента (если это целесообразно для best-effort модели), либо удалить неиспользуемый параметр из структуры конфигурации и YAML-файлов.

### T-5. Отсутствие статического анализатора (linter) в CI Pipeline (P3)
- **Актуальное место:** [`.github/workflows/ci.yml`](file:///.github/workflows/ci.yml), [`.golangci.yml`](file:///.golangci.yml).
- **Описание проблемы:** В корне репозитория присутствует детальный конфиг `.golangci.yml`, однако шаг запуска `golangci-lint` отсутствует в `ci.yml`.
- **Рекомендация:** Добавить job `golangci-lint-action` в `.github/workflows/ci.yml` с фиксацией версии линтера.

### T-6. Исторические пропуски номеров миграций Goose (P3)
- **Актуальное место:** [`backend/migrations/`](file:///backend/migrations/).
- **Описание проблемы:** В цепочке миграций отсутствуют номера `00002` (прыжок с 00001 на 00003) и `00009` (прыжок с 00008 на 00010). Также миграция `00013_add_pomodoros_estimated.sql` добавляет столбец, а следующая же миграция `00014_remove_pomodoros_estimated.sql` его удаляет.
- **Статус:** Как зафиксировано в правилах проекта, перенумеровывать существующие примененные миграции нельзя во избежание сбоя контрольных сумм goose в развернутых базах. Однако это создает путаницу при аудите и адаптации новых разработчиков.

---

## 5. Недоделки, заброшенные компоненты и пробелы тестирования

### U-1. Заброшенная заготовка Telegram-бота (`notifiers/telegram-bot/`) (P3)
- **Актуальное место:** [`notifiers/telegram-bot/cmd/main.go`](file:///notifiers/telegram-bot/cmd/main.go), [`notifiers/telegram-bot/internal/config/config.go`](file:///notifiers/telegram-bot/internal/config/config.go).
- **Описание проблемы:** Модуль содержит заброшенный прототип:
  - `cmd/main.go:12`: `// TODO: notification via tele/element bot`. Бот умеет только отвечать "Hello!" на команду `/hello`.
  - `internal/config/config.go`: пустой файл из 1 строки (`package config`).
  - Бот не интегрирован ни с базой данных, ни с очередью уведомлений, не связан с профилями пользователей, не входит в `docker-compose.yml`, `dev.ps1` и пайплайн развертывания CD.
- **Влияние на рантайм:** Бот не компилируется и не запускается в окружениях, поэтому не представляет риска для доступности или безопасности продакшена. Это чистый технический долг (**P3**).
- **Рекомендация:** Либо полноценно спроектировать и реализовать канал Telegram-уведомлений (связывание аккаунтов через токен/глубокую ссылку, воркер очереди), либо удалить заброшенную директорию из `go.work` во избежание дезинформации о возможностях системы.

### U-2. Наличие мертвых и неподключенных обработчиков (Dead Code) (P3)
- **Актуальное место:**
  1. [`backend/internal/http-server/handlers/auth/register/register.go`](file:///backend/internal/http-server/handlers/auth/register/register.go) — старый обработчик регистрации; публичный роут подключен к `account.Handler.Register`.
  2. [`backend/internal/http-server/handlers/auth/verify/verify.go`](file:///backend/internal/http-server/handlers/auth/verify/verify.go) — старый обработчик верификации; публичный роут подключен к `account.Handler.Verify`.
  3. [`backend/internal/http-server/handlers/contracts/contracts.go:68`](file:///backend/internal/http-server/handlers/contracts/contracts.go#L68) — метод `Handler.Settings` (смена часового пояса), который не смонтирован в `router.go` (вместо него используется `accounts.Profile`).
  4. [`backend/internal/storage/postgres/pomodoro.go:104, 129`](file:///backend/internal/storage/postgres/pomodoro.go#L104) — методы `StopPomodoroSession` и `DeletePomodoroSession` не вызываются ни одним маршрутом API (остановка сессий идет через `FinishPomodoroSession`).
- **Рекомендация:** Удалить устаревшие файлы и неиспользуемые методы, чтобы не поддерживать мертвый код и ложные тесты к нему.

### U-3. Отсутствие политик очистки устаревших данных (Data Lifecycle / Retention) (P2)
- **Актуальное место:** [`backend/internal/workers/cleanup/tokencleanup.go`](file:///backend/internal/workers/cleanup/tokencleanup.go).
- **Описание проблемы:** Фоновый воркер очистки удаляет исключительно просроченные `refresh_tokens` и `email_verification_tokens`. В системе отсутствуют механизмы очистки или архивации для:
  1. `password_reset_tokens` — просроченные токены сброса пароля накапливаются бесконечно (нет метода `DeleteExpiredPasswordResetTokens`).
  2. `password_reset_outbox` и `verification_email_outbox` — записи в статусах `sent`, `cancelled`, `failed` хранятся вечно.
  3. `api_operations` — результаты выполненных идемпотентных запросов с полными JSON-телами ответов не имеют TTL и не удаляются.
  4. `reminder_delivery_attempts` — лог попыток доставки напоминаний растет неограниченно.
  5. MongoDB `activities` — отсутствуют TTL-индексы для автоматического удаления старых записей журнала.
- **Рекомендация:** Реализовать плановые воркеры очистки для outbox-таблиц и `api_operations` (например, хранение записей 30 дней), добавить метод очистки старых reset-токенов, настроить TTL-индекс в MongoDB на `created_at`.

### U-4. Отсутствие составных индексов и Graceful Shutdown в `activity-logger` (P2)
- **Актуальное место:** [`activity-logger/cmd/main.go:72-126`](file:///activity-logger/cmd/main.go#L72-L126), [`activity-logger/cmd/main.go:151-165`](file:///activity-logger/cmd/main.go#L151-L165).
- **Описание проблемы:**
  - В MongoDB коллекции `activities` нет составного индекса `{user_id: 1, created_at: -1}`. При каждом вызове `GetLogs` MongoDB вынуждена делать полный просмотр коллекции (COLLSCAN) и сортировать документы в оперативной памяти. При превышении объема в 32 МБ запрос завершится ошибкой драйвера.
  - В `main.go` gRPC-сервер запускается через `grpcServer.Serve(lis)` без перехвата сигналов `os.Signal` (`SIGINT`, `SIGTERM`). При перезапуске контейнера активные запросы обрываются аварийно, не дожидаясь завершения операций MongoDB.
- **Рекомендация:**
  1. При старте сервиса создавать индекс: `collection.Indexes().CreateOne(ctx, mongo.IndexModel{Keys: bson.D{{"user_id", 1}, {"created_at", -1}}})`.
  2. Добавить перехват сигналов завершения и вызов `grpcServer.GracefulStop()`.

### U-5. Полное отсутствие тестов для PostgreSQL-хранилища в `notifiers/shared` (P3)
- **Актуальное место:** [`notifiers/shared/storage/postgres/`](file:///notifiers/shared/storage/postgres/) (`reminders.go`, `reset.go`, `verification.go`).
- **Описание проблемы:** Пакет содержит ключевую логику аренды задач (lease mechanism с `SKIP LOCKED`), обновления статусов попыток и фиксации результатов отправки писем. При запуске тестов модуля `notifiers`:
  ```text
  ? github.com/kirill010106/todo-notificator/notifiers/shared/storage/postgres [no test files]
  ```
  Пакет не покрыт ни юнит-, ни интеграционными тестами.
- **Рекомендация:** Написать интеграционные тесты с использованием тестовой БД или sqlmock для проверки аренды записей, конкурентного захвата и корректности переходов статусов.

---

## 6. Разбор исторического замечания №4 из аудита от 20.10.2026 (бывший P2)

В первоначальной таблице безопасности пункт **№4** имел статус **P2** и формулировался как:
> *«Неатомарность публичной регистрации: пользователь создается до отправки письма и генерации токенов без единой транзакции»*.

При детальной перепроверке выяснилось, что **для актуального сервиса это замечание не подтвердилось (ложное срабатывание)**:
1. В маршрутизаторе [`router.go:144`](file:///backend/internal/http-server/router/router.go#L144) публичный маршрут `POST /api/v1/register` вызывает [`account.Handler.Register`](file:///backend/internal/http-server/handlers/account/account.go#L76), а не старый файл [`handlers/auth/register/register.go`](file:///backend/internal/http-server/handlers/auth/register/register.go).
2. Метод [`RegisterAccount`](file:///backend/internal/storage/postgres/account.go#L69) открывает единую транзакцию PostgreSQL:
   ```text
   BEGIN -> INSERT users -> queueVerification (INSERT email_verification_tokens + outbox) -> createSession (INSERT refresh_tokens) -> COMMIT
   ```
   При сбое любого промежуточного этапа (например, недоступности очереди outbox) срабатывает `tx.Rollback()`, что полностью предотвращает создание «полузарегистрированных» пользователей.
3. Старый код `handlers/auth/register/register.go` действительно не был транзакционным, но он является **мертвым кодом** и не подключен к живому маршруту. В соответствии с правилами проекта (`AGENTS.md`) неподключенный код не объявляется рабочим дефектом системы.

---

## 7. Приоритетный план устранения замечаний

### Фаза 1. Устранение рисков безопасности и целостности (P1 - P2)
1. **Хеширование токенов верификации (S-1):** Создать миграцию 00028 для хеширования токенов в `email_verification_tokens`, перевести логику на SHA-256.
2. **Лимиты размера тела (S-2):** Добавить `http.MaxBytesReader` в `bulk-delete`, `categories` и `webhooks/yookassa`.
3. **Валидация длины категорий (B-1):** Добавить `max=64` в DTO запросов создания и обновления категорий.
4. **Защита персональных данных в логах (S-3):** Убрать логирование `req.GetDetailsJson()` в `activity-logger`.
5. **Безопасная остановка сервера (B-5, S-4):** Добавить `WriteTimeout` для backend HTTP-сервера, устранить `os.Exit(1)` в пользу возврата ошибки из `run()`.

### Фаза 2. Эксплуатационная надежность и устранение багов (P2)
1. **Ограничение и индексация в `activity-logger` (U-4):** Создать индекс `{user_id: 1, created_at: -1}` и добавить `GracefulStop()`.
2. **Ограничение выборки платежей в sync (B-3):** Добавить `LIMIT 5` для `GetPendingPayments`.
3. **Безопасный `BulkDeleteTasks` (B-2):** Переписать SQL на `ANY($2::bigint[])`, ограничить размер входного массива в хендлере.
4. **Очистка устаревших данных (U-3):** Добавить периодическую очистку `password_reset_tokens`, `api_operations` и outbox-таблиц.

### Фаза 3. Рефакторинг и ликвидация технического долга (P3)
1. **Удаление мертвого кода (U-2):** Удалить неиспользуемые старые хендлеры и методы.
2. **Решение по Telegram-боту (U-1):** Удалить заглушку либо запланировать полноценную реализацию.
3. **Тестирование `notifiers/shared/storage` (U-5):** Написать тесты на аренду и очереди.
4. **Подключение линтера в CI (T-5):** Добавить запуск `golangci-lint` в GitHub Actions.
5. **Постепенное выделение слоев Clean Architecture (T-1):** Выделение сценариев из `storage/postgres`.
