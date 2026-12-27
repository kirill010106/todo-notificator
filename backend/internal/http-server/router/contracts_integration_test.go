//go:build integration

package router_test

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	app "github.com/kirill010106/todo-notificator"
	"github.com/kirill010106/todo-notificator/internal/config"
	"github.com/kirill010106/todo-notificator/internal/domain"
	"github.com/kirill010106/todo-notificator/internal/http-server/router"
	"github.com/kirill010106/todo-notificator/internal/lib/jwt"
	"github.com/kirill010106/todo-notificator/internal/storage/postgres"
	"github.com/pressly/goose/v3"
	"github.com/rvinnie/yookassa-sdk-go/yookassa"
	"github.com/rvinnie/yookassa-sdk-go/yookassa/opts"
	"github.com/stretchr/testify/require"
	"github.com/testcontainers/testcontainers-go"
	pg "github.com/testcontainers/testcontainers-go/modules/postgres"
	"github.com/testcontainers/testcontainers-go/wait"
)

type releasePaymentTransport func(*http.Request) (*http.Response, error)

func (f releasePaymentTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

// Exercises the real router, auth, command middleware and storage together.
func TestAPIContracts(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	provider, err := testcontainers.ProviderDocker.GetProvider()
	require.NoError(t, err, "Docker is required with -tags integration")
	require.NoError(t, provider.Health(ctx))
	container, err := pg.Run(ctx, "postgres:16-alpine", pg.WithDatabase("httpcontracts"), pg.WithUsername("postgres"), pg.WithPassword("postgres"), testcontainers.WithWaitStrategy(wait.ForLog("database system is ready to accept connections").WithOccurrence(2)))
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, container.Terminate(context.Background())) })
	dsn, err := container.ConnectionString(ctx, "sslmode=disable")
	require.NoError(t, err)
	store, err := postgres.New(dsn)
	require.NoError(t, err)
	t.Cleanup(func() { _ = store.Close() })
	goose.SetBaseFS(app.MigrationsFS)
	require.NoError(t, goose.SetDialect("postgres"))
	require.NoError(t, goose.Up(store.DB, "migrations"))
	user, err := store.SaveUser(ctx, "http@test.local", []byte("test"))
	require.NoError(t, err)
	_, err = store.DB.ExecContext(ctx, `UPDATE users SET is_verified=true WHERE id=$1`, user)
	require.NoError(t, err)
	// The token deliberately retains the old unverified flag.
	token, err := jwt.NewAccessToken(domain.User{ID: user}, "secret", time.Hour)
	require.NoError(t, err)
	handler := router.New(router.Config{Log: slog.New(slog.DiscardHandler), Storage: store, AppConfig: &config.Config{AppSecret: "secret"}})
	request := func(method, path, body, key string, expected int) map[string]any {
		t.Helper()
		req := httptest.NewRequest(method, "/api/v1"+path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Idempotency-Key", key)
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, req)
		require.Equal(t, expected, res.Code, res.Body.String())
		var payload map[string]any
		require.NoError(t, json.Unmarshal(res.Body.Bytes(), &payload))
		return payload
	}
	idle := request("GET", "/me/focus", "", "", 200)
	require.Equal(t, "idle", idle["focus"].(map[string]any)["phase"])
	created := request("POST", "/tasks", `{"title":"HTTP task","deadline":"2099-01-01T00:00:00Z"}`, "create", 201)
	replay := request("POST", "/tasks", `{"deadline":"2099-01-01T00:00:00Z","title":"HTTP task"}`, "create", 201)
	require.Equal(t, created, replay)
	id := int64(created["id"].(float64))
	updated := request("PATCH", fmt.Sprintf("/tasks/%d", id), `{"deadline":null,"status":"done"}`, "complete", 200)
	require.Nil(t, updated["task"].(map[string]any)["deadline"])
	require.Equal(t, float64(10), updated["rewards"].(map[string]any)["task_xp"])
	require.Equal(t, "idle", updated["focus"].(map[string]any)["phase"])
	conflict := request("POST", "/tasks", `{"title":"Other"}`, "create", 409)
	require.Equal(t, "IDEMPOTENCY_KEY_REUSED", conflict["code"])
	require.NotEmpty(t, conflict["request_id"])
	require.Contains(t, conflict, "field_errors")
	request("PATCH", "/me/stats", `{"points":99999}`, "", 405)
	request("PATCH", "/me/profile", `{"timezone":"Europe/Moscow"}`, "", 200)
	today := request("GET", "/me/today", "", "", 200)
	require.Equal(t, "Europe/Moscow", today["timezone"])
	claim := request("POST", "/me/quests/create_task/claim", `{"points":99999}`, "claim", 410)
	require.Equal(t, "MECHANIC_RETIRED", claim["code"])
	request("POST", "/me/quests/create_task/claim", `{}`, "claim-again", 410)
	bootstrap := request("GET", "/me/bootstrap", "", "", 200)
	require.Equal(t, "Europe/Moscow", bootstrap["user"].(map[string]any)["timezone"])
	require.Contains(t, bootstrap, "focus")

	t.Run("tasks screen real HTTP, shared filters, calendar and completed metadata", func(t *testing.T) {
		summary := request("GET", "/tasks/summary", "", "", 200)
		require.Equal(t, "Europe/Moscow", summary["timezone"])
		start, err := time.Parse(time.RFC3339, summary["day_start"].(string))
		require.NoError(t, err)
		end, err := time.Parse(time.RFC3339, summary["day_end"].(string))
		require.NoError(t, err)
		require.Equal(t, 0, start.Hour())
		require.Equal(t, 24*time.Hour, end.Sub(start))
		category, err := store.CreateCategory(ctx, domain.Category{UserID: user, Name: "Screen"})
		require.NoError(t, err)
		foreignUser, err := store.SaveUser(ctx, "foreign-screen@test.local", []byte("test"))
		require.NoError(t, err)
		foreignTask, err := store.SaveTask(ctx, domain.Task{UserID: foreignUser, Title: "screen-filter", Status: "pending"})
		require.NoError(t, err)
		request("GET", fmt.Sprintf("/tasks/%d", foreignTask), "", "", 404)
		_, err = store.DB.ExecContext(ctx, `INSERT INTO tasks(user_id,title,description,status,deadline,category_id)
   SELECT $1,'screen-filter','','pending'::task_status,$2,$3 FROM generate_series(1,125)`, user, start, category)
		require.NoError(t, err)
		// Same boundary conditions apply to done and pending, independently of pagination.
		_, err = store.DB.ExecContext(ctx, `INSERT INTO tasks(user_id,title,description,status,deadline) VALUES
   ($1,'screen-filter','','pending',$2),($1,'screen-filter','','pending',$3),
   ($1,'screen-filter','','pending',NULL),($1,'screen-filter','','done',$4),($1,'screen-filter','','burnt',$4)`, user, start.Add(-time.Second), end, start)
		require.NoError(t, err)
		common := fmt.Sprintf("search=screen-filter&category_ids=%d&include_uncategorized=true", category)
		summary = request("GET", "/tasks/summary?"+common, "", "", 200)
		counts := summary["counts"].(map[string]any)
		require.Equal(t, map[string]any{"all": float64(128), "overdue": float64(1), "today": float64(125), "upcoming": float64(1), "undated": float64(1)}, counts)
		rangeQuery := "&deadline_from=" + url.QueryEscape(start.Format(time.RFC3339)) + "&deadline_before=" + url.QueryEscape(end.Format(time.RFC3339))
		listed := request("GET", "/tasks?"+common+rangeQuery+"&status=pending&limit=20&offset=120", "", "", 200)
		require.Len(t, listed["tasks"], 5)
		require.Equal(t, float64(125), listed["pagination"].(map[string]any)["total"])
		listed = request("GET", "/tasks?"+common+rangeQuery+"&status=done", "", "", 200)
		require.Equal(t, float64(1), listed["pagination"].(map[string]any)["total"])
		listed = request("GET", "/tasks?search=screen-filter&include_uncategorized=true&status=pending", "", "", 200)
		require.Equal(t, float64(3), listed["pagination"].(map[string]any)["total"])
		// Saved sent reminders count, cancelled settings do not.
		var reminderTask int64
		require.NoError(t, store.DB.QueryRowContext(ctx, `SELECT id FROM tasks WHERE user_id=$1 AND title='screen-filter' AND category_id=$2 LIMIT 1`, user, category).Scan(&reminderTask))
		_, err = store.DB.ExecContext(ctx, `INSERT INTO task_reminders(task_id,offset_minutes,scheduled_at,status,sent_at,next_attempt_at) VALUES($1,0,$2,'sent',$2,$2)`, reminderTask, start)
		require.NoError(t, err)
		filtered := request("GET", "/tasks/summary?"+common+"&has_reminders=true", "", "", 200)
		require.Equal(t, float64(1), filtered["counts"].(map[string]any)["all"])
		filteredList := request("GET", "/tasks?"+common+"&has_reminders=false&status=pending", "", "", 200)
		require.Equal(t, float64(127), filteredList["pagination"].(map[string]any)["total"])
		for _, query := range []string{"category_ids=0", "category_id=1&category_ids=1", "has_reminders=yes", "include_uncategorized=1"} {
			request("GET", "/tasks?"+query, "", "", 400)
		}
		request("GET", "/tasks/summary?status=done", "", "", 400)
		detail := request("GET", fmt.Sprintf("/tasks/%d", id), "", "", 200)["task"].(map[string]any)
		require.NotNil(t, detail["completed_at"])
		completedAt := detail["completed_at"]
		repeated := request("PATCH", fmt.Sprintf("/tasks/%d", id), `{"status":"done"}`, "repeat-complete", 200)
		require.Equal(t, completedAt, repeated["task"].(map[string]any)["completed_at"])
		require.Equal(t, float64(0), repeated["rewards"].(map[string]any)["task_xp"])
		require.Equal(t, repeated, request("PATCH", fmt.Sprintf("/tasks/%d", id), `{"status":"done"}`, "repeat-complete", 200))
		initial := request("GET", "/me/bootstrap", "", "", 200)
		for _, raw := range initial["tasks"].([]any) {
			task := raw.(map[string]any)
			require.Contains(t, task, "completed_at")
		}
		// The original task is older than bootstrap's page; direct ID lookup remains available.
		reopened := request("PATCH", fmt.Sprintf("/tasks/%d", id), `{"status":"pending"}`, "reopen", 200)
		require.Nil(t, reopened["task"].(map[string]any)["completed_at"])
		request("POST", "/tasks/bulk-complete", fmt.Sprintf(`{"task_ids":[%d]}`, id), "bulk-screen", 200)
		detail = request("GET", fmt.Sprintf("/tasks/%d", id), "", "", 200)["task"].(map[string]any)
		require.NotNil(t, detail["completed_at"])
		require.NotEqual(t, completedAt, detail["completed_at"])
		var latestTask int64
		require.NoError(t, store.DB.QueryRowContext(ctx, `SELECT MAX(id) FROM tasks WHERE user_id=$1 AND title='screen-filter'`, user).Scan(&latestTask))
		request("PATCH", fmt.Sprintf("/tasks/%d", latestTask), `{"status":"done"}`, "latest-complete", 200)
		initial = request("GET", "/me/bootstrap", "", "", 200)
		require.Equal(t, float64(latestTask), initial["tasks"].([]any)[0].(map[string]any)["id"])
		require.NotNil(t, initial["tasks"].([]any)[0].(map[string]any)["completed_at"])
		cancelled, cancel := context.WithCancel(ctx)
		cancel()
		_, _, err = store.GetTasks(cancelled, user, 20, 0, domain.TaskFilter{})
		require.ErrorIs(t, err, context.Canceled)
		_, err = store.GetTaskSummary(cancelled, user, domain.TaskFilter{})
		require.ErrorIs(t, err, context.Canceled)

	})

	t.Run("payment creation retries without locking the account and disabled sync stays pending", func(t *testing.T) {
		original := handler
		defer func() { handler = original }()
		transport := releasePaymentTransport(func(r *http.Request) (*http.Response, error) {
			probe, cancel := context.WithTimeout(r.Context(), 2*time.Second)
			defer cancel()
			// A provider call must not run while the router holds the user's row lock.
			_, err := store.DB.ExecContext(probe, `UPDATE users SET email=email WHERE id=$1`, user)
			if err != nil {
				return nil, err
			}
			paymentID := "release-" + r.Header.Get("Idempotence-Key")[:20]
			body := fmt.Sprintf(`{"id":%q,"status":"pending","confirmation":{"type":"redirect","confirmation_url":"https://checkout.test/%s"}}`, paymentID, paymentID)
			return &http.Response{StatusCode: 200, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body))}, nil
		})
		client := yookassa.NewClient("shop", "key", opts.WithHTTPClient(http.Client{Transport: transport, Timeout: 5 * time.Second}))
		handler = router.New(router.Config{Log: slog.New(slog.DiscardHandler), Storage: store, YooClient: client, AppConfig: &config.Config{AppSecret: "secret", ClientURL: "https://app.test"}})
		first := request("POST", "/payments/create", `{}`, "payment-retry", 200)
		again := request("POST", "/payments/create", `{}`, "payment-retry", 200)
		require.Equal(t, first, again)
		var count int
		require.NoError(t, store.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM payments WHERE user_id=$1`, user).Scan(&count))
		require.Equal(t, 1, count)
		pending := request("POST", "/payments/sync", `{}`, "", 200)
		require.Equal(t, "pending", pending["payment_status"])
		callback := httptest.NewRequest("POST", "/api/v1/webhooks/yookassa", strings.NewReader(`{"event":"payment.succeeded","object":{"id":"unverified"}}`))
		callback.RemoteAddr = "127.0.0.1:12345"
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, callback)
		require.Equal(t, http.StatusServiceUnavailable, response.Code)
	})

	t.Run("invalid contracts do not mutate state", func(t *testing.T) {
		for _, tc := range []struct {
			method, path, body string
			status             int
		}{
			{"GET", "/me/today?limit=0", "", 400},
			{"GET", "/me/today?limit=101", "", 400},
			{"GET", "/me/today?today_offset=-1", "", 400},
			{"GET", "/me/today?overdue_offset=abc", "", 400},
			{"GET", "/me/today?timezone=not-a-zone", "", 400},
			{"PATCH", "/me/profile", "{", 400},
			{"PATCH", "/me/profile", `{}`, 400},
			{"PATCH", "/me/profile", `{"timezone":"not-a-zone"}`, 400},
			{"POST", "/me/quests/unknown/claim", `{}`, 410},
			{"POST", "/me/rewards/daily-chest/claim", `{}`, 410},
			{"POST", "/me/focus/resume", `{}`, 409},
			{"POST", "/tasks", "", 400},
			{"POST", "/tasks", "{", 400},
			{"POST", "/tasks", `{"title":""}`, 400},
			{"PATCH", fmt.Sprintf("/tasks/%d", id), "", 400},
			{"PATCH", fmt.Sprintf("/tasks/%d", id), "{", 400},
			{"PATCH", fmt.Sprintf("/tasks/%d", id), `{"status":"invalid"}`, 400},
		} {
			payload := request(tc.method, tc.path, tc.body, "", tc.status)
			require.NotEmpty(t, payload["code"])
			require.NotEmpty(t, payload["request_id"])
		}
	})
	t.Run("focus commands return persisted phases", func(t *testing.T) {
		started := request("POST", "/pomodoros/start", `{}`, "focus-start", 201)
		sessionID := int64(started["session"].(map[string]any)["id"].(float64))
		request("POST", "/pomodoros/start", `{}`, "focus-conflict", 409)
		paused := request("POST", fmt.Sprintf("/pomodoros/%d/pause", sessionID), "", "pause", 200)
		require.Equal(t, "extra_break", paused["focus"].(map[string]any)["phase"])
		resumed := request("POST", "/me/focus/resume", "", "resume", 200)
		require.Equal(t, "focus", resumed["focus"].(map[string]any)["phase"])
		newID := int64(resumed["focus"].(map[string]any)["session"].(map[string]any)["id"].(float64))
		require.NotEqual(t, sessionID, newID)
		sessionID = newID
		_, err := store.DB.ExecContext(ctx, `UPDATE pomodoro_sessions SET started_at=CURRENT_TIMESTAMP-INTERVAL '25 minutes' WHERE id=$1`, sessionID)
		require.NoError(t, err)
		finished := request("POST", fmt.Sprintf("/pomodoros/%d/stop", sessionID), `{"action":"completed","finish_task":false}`, "finish", 200)
		require.Equal(t, "recovery_break", finished["focus"].(map[string]any)["phase"])
		idle := request("POST", "/me/focus/rest/finish", "", "rest-finish", 200)
		require.Equal(t, "idle", idle["focus"].(map[string]any)["phase"])
	})
	t.Run("bootstrap settles overdue focus before returning statistics", func(t *testing.T) {
		var before int
		require.NoError(t, store.DB.QueryRowContext(ctx, `SELECT COALESCE(total_pomodoros,0) FROM user_stats WHERE user_id=$1`, user).Scan(&before))
		started := request("POST", "/pomodoros/start", `{}`, "bootstrap-focus-start", 201)
		id := int64(started["session"].(map[string]any)["id"].(float64))
		_, err := store.DB.ExecContext(ctx, `UPDATE pomodoro_sessions SET started_at=CURRENT_TIMESTAMP-INTERVAL '1 hour' WHERE id=$1`, id)
		require.NoError(t, err)
		for i := 0; i < 2; i++ {
			loaded := request("GET", "/me/bootstrap", "", "", 200)
			require.Equal(t, "recovery_break", loaded["focus"].(map[string]any)["phase"])
			require.Equal(t, float64(before+1), loaded["stats"].(map[string]any)["total_pomodoros"])
			require.Nil(t, loaded["active_pomodoro"])
		}
		request("POST", "/me/focus/rest/finish", "", "bootstrap-rest-finish", 200)
	})
	t.Run("reminder contract and profile limits", func(t *testing.T) {
		created := request("POST", "/tasks", `{"title":"Reminders","deadline":"2099-01-01T12:00:00Z","reminders":[{"offset_minutes":1640},{"offset_minutes":0}]}`, "reminder-create", 201)
		id := int64(created["id"].(float64))
		path := fmt.Sprintf("/tasks/%d", id)
		task := created["task"].(map[string]any)
		require.Len(t, task["reminders"], 2)
		require.NotContains(t, task, "reminder_at")
		require.NotContains(t, task, "is_notified")
		failed := request("PATCH", path, `{"reminders":[{"offset_minutes":0},{"offset_minutes":1},{"offset_minutes":2}]}`, "reminder-limit", 403)
		require.Equal(t, "REMINDER_LIMIT_REACHED", failed["code"])
		require.Contains(t, failed["field_errors"], "reminders")
		invalid := request("PATCH", path, `{"reminders":[{"offset_minutes":1.5}]}`, "reminder-invalid", 400)
		require.Contains(t, invalid["field_errors"], "reminders.0")
		request("PATCH", path, `{"reminder_at":null}`, "reminder-old", 400)
		request("POST", "/tasks", `{"title":"old","is_notified":false}`, "reminder-old-create", 400)
		request("PATCH", path, `{"reminders":null}`, "reminder-null", 400)
		request("PATCH", path, `{"reminders":[{"scheduled_at":"2099-01-01T00:00:00Z"}]}`, "reminder-absolute", 400)
		profile := request("GET", "/me/bootstrap", "", "", 200)["user"].(map[string]any)
		require.Equal(t, float64(2), profile["reminders_per_task_limit"])
		require.NotContains(t, profile, "reminders_limit")
		require.NoError(t, store.SetPremiumStatus(ctx, user, true))
		profile = request("GET", "/me/bootstrap", "", "", 200)["user"].(map[string]any)
		require.Nil(t, profile["reminders_per_task_limit"])
		request("PATCH", path, `{"reminders":[{"offset_minutes":0},{"offset_minutes":1},{"offset_minutes":2}]}`, "reminder-premium", 200)
		require.NoError(t, store.SetPremiumStatus(ctx, user, false))
		request("PATCH", path, `{"reminders":[],"deadline":null}`, "reminder-clear", 200)
	})

	t.Run("downgrade rejects four to three without changing reminders", func(t *testing.T) {
		require.NoError(t, store.SetPremiumStatus(ctx, user, true))
		created := request("POST", "/tasks", `{"title":"Downgrade","deadline":"2099-01-01T12:00:00Z","reminders":[{"offset_minutes":0},{"offset_minutes":1},{"offset_minutes":2},{"offset_minutes":3}]}`, "downgrade-create", 201)
		id := int64(created["id"].(float64))
		require.NoError(t, store.SetPremiumStatus(ctx, user, false))

		snapshot := func() string {
			t.Helper()
			var rows string
			var scheduled int
			require.NoError(t, store.DB.QueryRowContext(ctx, `
				SELECT jsonb_agg(r ORDER BY id)::text, count(*) FILTER (WHERE status='scheduled')
				FROM task_reminders r WHERE task_id=$1`, id).Scan(&rows, &scheduled))
			require.Equal(t, 4, scheduled)
			return rows
		}
		before := snapshot()
		task, err := store.GetTask(ctx, user, id)
		require.NoError(t, err)
		require.Len(t, task.Reminders, 4)
		var keep []domain.ReminderInput
		for _, r := range task.Reminders[:3] {
			keep = append(keep, domain.ReminderInput{ID: r.ID, OffsetMinutes: r.OffsetMinutes})
		}
		body, err := json.Marshal(map[string]any{"reminders": keep})
		require.NoError(t, err)
		failed := request("PATCH", fmt.Sprintf("/tasks/%d", id), string(body), "downgrade-reduce", 403)
		require.Equal(t, "REMINDER_LIMIT_REACHED", failed["code"])
		require.Equal(t, before, snapshot())
	})

	t.Run("shop purchases replay and cancellation has no penalty", func(t *testing.T) {
		initial := request("GET", "/me/shop", "", "", 200)
		require.NotEmpty(t, initial["catalog"])
		imported := request("POST", "/me/shop/actions", `{"action":"import_legacy","legacy":{"coins":99999,"activeTheme":"violet"}}`, "shop-import", 200)
		coins := imported["wallet"].(map[string]any)["coins"]
		bought := request("POST", "/me/shop/actions", `{"action":"buy","item_id":"ocean"}`, "shop-buy", 200)
		replay := request("POST", "/me/shop/actions", `{"action":"buy","item_id":"ocean"}`, "shop-buy", 200)
		require.Equal(t, bought, replay)
		require.Equal(t, coins.(float64)-40, bought["wallet"].(map[string]any)["coins"])
		request("POST", "/me/shop/actions", `{"action":"buy","item_id":"xp_boost"}`, "shop-expensive", 404)
		request("POST", "/me/shop/actions", `{"action":"equip","item_id":"ocean"}`, "shop-equip", 200)
		request("POST", "/me/shop/actions", `{"action":"unknown"}`, "shop-invalid", 400)
		request("POST", "/me/shop/actions", `{"action":"buy","unknown":true}`, "shop-shape", 400)
		started := request("POST", "/pomodoros/start", `{}`, "cancel-start", 201)
		sessionID := int64(started["session"].(map[string]any)["id"].(float64))
		require.NotNil(t, started["focus"].(map[string]any)["cancel_until"])
		path := fmt.Sprintf("/pomodoros/%d/cancel", sessionID)
		cancelled := request("POST", path, `{}`, "cancel-early", 200)
		require.Equal(t, "idle", cancelled["focus"].(map[string]any)["phase"])
		require.Equal(t, float64(0), cancelled["rewards"].(map[string]any)["penalty_xp"])
		request("POST", path, `{}`, "cancel-again", 409)
		request("POST", "/pomodoros/nope/cancel", `{}`, "cancel-invalid", 400)
	})

	t.Run("account HTTP sessions profile changes and password recovery", func(t *testing.T) {
		accounts := router.New(router.Config{Log: slog.New(slog.DiscardHandler), Storage: store, AppConfig: &config.Config{
			AppSecret: "account-test-secret", AccessTokenTTL: time.Hour, RefreshTokenTTL: 24 * time.Hour,
		}})
		call := func(method, path, body, access string, status int) map[string]any {
			t.Helper()
			req := httptest.NewRequest(method, "/api/v1"+path, strings.NewReader(body)).WithContext(ctx)
			req.Header.Set("Content-Type", "application/json")
			if access != "" {
				req.Header.Set("Authorization", "Bearer "+access)
			}
			res := httptest.NewRecorder()
			accounts.ServeHTTP(res, req)
			require.Equal(t, status, res.Code, "%s %s: %s", method, path, res.Body.String())
			var result map[string]any
			require.NoError(t, json.Unmarshal(res.Body.Bytes(), &result))
			return result
		}
		registration := `{"email":"account-http@test.local","password":"password123","display_name":"Initial name"}`
		session := call("POST", "/register", registration, "", 200)
		id := int64(session["user_id"].(float64))
		access, refresh := session["access_token"].(string), session["refresh_token"].(string)
		require.NotEmpty(t, access)
		require.NotEmpty(t, refresh)
		require.Equal(t, float64(3600), session["expires_in"])
		require.Equal(t, "EMAIL_EXISTS", call("POST", "/register", registration, "", 409)["code"])

		call("PATCH", "/me/profile", `{"display_name":" Updated name "}`, access, 200)
		call("PATCH", "/me/profile", `{"timezone":"Europe/Moscow"}`, access, 200)
		profile := call("GET", "/me/profile", "", access, 200)["profile"].(map[string]any)
		require.Equal(t, "Updated name", profile["display_name"])
		require.Equal(t, "Europe/Moscow", profile["timezone"])
		call("PATCH", "/me/profile", `{"display_name":""}`, access, 200)
		profile = call("GET", "/me/profile", "", access, 200)["profile"].(map[string]any)
		require.Empty(t, profile["display_name"])
		require.Equal(t, "Europe/Moscow", profile["timezone"])

		var verification string
		require.NoError(t, store.DB.QueryRowContext(ctx, `SELECT token FROM email_verification_tokens WHERE user_id=$1`, id).Scan(&verification))
		call("GET", "/verify?token="+verification, "", "", 200)
		call("GET", "/verify?token="+verification, "", "", 400)
		profile = call("GET", "/me/profile", "", access, 200)["profile"].(map[string]any)
		require.Equal(t, true, profile["is_verified"])

		call("POST", "/me/email", `{"current_password":"password123"}`, access, 400)
		call("POST", "/me/email", `{"email":"invalid","current_password":"password123"}`, access, 400)
		call("POST", "/me/email", `{"email":"changed-http@test.local","current_password":"wrong-password"}`, access, 400)
		changed := call("POST", "/me/email", `{"email":"changed-http@test.local","current_password":"password123"}`, access, 200)
		require.Equal(t, true, changed["changed"])
		call("GET", "/me/profile", "", access, 401)
		call("POST", "/refresh", fmt.Sprintf(`{"refresh_token":%q}`, refresh), "", 401)
		access, refresh = changed["access_token"].(string), changed["refresh_token"].(string)
		unchanged := call("POST", "/me/email", `{"email":"changed-http@test.local","current_password":"password123"}`, access, 200)
		require.Equal(t, false, unchanged["changed"])
		require.NotContains(t, unchanged, "access_token")
		call("POST", "/me/password", `{"current_password":"password123","new_password":"short"}`, access, 400)
		changed = call("POST", "/me/password", `{"current_password":"password123","new_password":"password456"}`, access, 200)
		call("GET", "/me/profile", "", access, 401)
		call("POST", "/refresh", fmt.Sprintf(`{"refresh_token":%q}`, refresh), "", 401)
		access, refresh = changed["access_token"].(string), changed["refresh_token"].(string)
		profile = call("GET", "/me/profile", "", access, 200)["profile"].(map[string]any)
		require.Equal(t, "changed-http@test.local", profile["email"])
		require.Equal(t, false, profile["is_verified"])

		unknown := call("POST", "/password/forgot", `{"email":"missing-http@test.local"}`, "", 202)
		known := call("POST", "/password/forgot", `{"email":"changed-http@test.local"}`, "", 202)
		require.Equal(t, unknown, known)
		var reset string
		require.NoError(t, store.DB.QueryRowContext(ctx, `SELECT token FROM password_reset_outbox WHERE user_id=$1 AND status='scheduled'`, id).Scan(&reset))
		call("POST", "/password/reset", `{"token":"invalid-reset","new_password":"password789"}`, "", 400)
		body := fmt.Sprintf(`{"token":%q,"new_password":"password789"}`, reset)
		call("POST", "/password/reset", body, "", 200)
		call("POST", "/password/reset", body, "", 400)
		call("GET", "/me/profile", "", access, 401)
		call("POST", "/refresh", fmt.Sprintf(`{"refresh_token":%q}`, refresh), "", 401)
		call("POST", "/login", `{"email":"changed-http@test.local","password":"password456"}`, "", 401)
		login := call("POST", "/login", `{"email":"changed-http@test.local","password":"password789"}`, "", 200)
		profile = call("GET", "/me/profile", "", login["access_token"].(string), 200)["profile"].(map[string]any)
		require.Equal(t, false, profile["is_verified"])
		var pendingSecrets int
		require.NoError(t, store.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM password_reset_outbox WHERE user_id=$1 AND token IS NOT NULL`, id).Scan(&pendingSecrets))
		require.Zero(t, pendingSecrets)
	})

	t.Run("focus presence validates and expires through real routes", func(t *testing.T) {
		for _, body := range []string{`{"session_id":-1}`, `{"abandon_session_id":-1}`, `{"unknown":1}`, `{} {}`, `{"session_id":1.5}`, "{"} {
			request("POST", "/me/focus/presence", body, "", 400)
		}
		started := request("POST", "/pomodoros/start", `{}`, "presence-start", 201)
		sessionID := int64(started["session"].(map[string]any)["id"].(float64))
		presence := request("POST", "/me/focus/presence", fmt.Sprintf(`{"session_id":%d}`, sessionID), "", 200)
		require.Equal(t, "focus", presence["focus"].(map[string]any)["phase"])
		_, err := store.DB.ExecContext(ctx, `UPDATE pomodoro_sessions SET presence_expires_at=clock_timestamp()-INTERVAL '1 second',started_at=clock_timestamp()-INTERVAL '25 minutes' WHERE id=$1`, sessionID)
		require.NoError(t, err)
		request("POST", fmt.Sprintf("/pomodoros/%d/stop", sessionID), `{"action":"completed"}`, "presence-expired", 404)
		presence = request("POST", "/me/focus/presence", fmt.Sprintf(`{"session_id":%d}`, sessionID), "", 200)
		focus := presence["focus"].(map[string]any)
		require.Nil(t, focus["session"])
		require.Equal(t, "connection_lost", focus["last_interruption"].(map[string]any)["reason"])
	})

}
