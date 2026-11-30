package get

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/go-chi/chi/v5"
	"github.com/kirill010106/todo-notificator/internal/domain"
	authmw "github.com/kirill010106/todo-notificator/internal/http-server/middleware/auth"
	"github.com/kirill010106/todo-notificator/internal/lib/jwt"
	"github.com/stretchr/testify/require"
	"log/slog"
	"net/http/httptest"
	"testing"
	"time"
)

type summaryStub struct {
	t      *testing.T
	err    error
	calls  int
	filter domain.TaskFilter
}

func (s *summaryStub) GetTaskSummary(ctx context.Context, userID int64, filter domain.TaskFilter) (domain.TaskSummary, error) {
	require.Equal(s.t, int64(42), userID)
	s.calls++
	s.filter = filter
	return domain.TaskSummary{Timezone: "Europe/Moscow", Counts: domain.TaskPeriodCounts{All: 120, Today: 119, Undated: 1}}, s.err
}
func TestSummaryHandler(t *testing.T) {
	for _, tc := range []struct {
		name, query   string
		err           error
		auth          bool
		status, calls int
	}{
		{"success", "search=hello&category_ids=2,3&include_uncategorized=true&has_reminders=true", nil, true, 200, 1},
		{"unauthorized", "", nil, false, 401, 0},
		{"storage error", "", errors.New("database failed"), true, 500, 1},
		{"invalid category", "category_ids=no", nil, true, 400, 0},
		{"unsupported range", "has_deadline=true", nil, true, 400, 0},
		{"unsupported status", "status=pending", nil, true, 400, 0},
		{"unsupported pagination", "limit=1", nil, true, 400, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			stub := &summaryStub{t: t, err: tc.err}
			h := NewSummary(slog.New(slog.DiscardHandler), stub)
			router := chi.NewRouter()
			router.Use(authmw.New("secret"))
			router.Get("/tasks/summary", h)
			req := httptest.NewRequest("GET", "/tasks/summary?"+tc.query, nil)
			if tc.auth {
				token, err := jwt.NewAccessToken(domain.User{ID: 42}, "secret", time.Hour)
				require.NoError(t, err)
				req.Header.Set("Authorization", "Bearer "+token)
			}
			res := httptest.NewRecorder()
			router.ServeHTTP(res, req)
			require.Equal(t, tc.status, res.Code, res.Body.String())
			require.Equal(t, tc.calls, stub.calls)
			if tc.status == 200 {
				var summary domain.TaskSummary
				require.NoError(t, json.Unmarshal(res.Body.Bytes(), &summary))
				require.Equal(t, 120, summary.Counts.All)
				require.Equal(t, []int64{2, 3}, stub.filter.CategoryIDs)
				require.True(t, stub.filter.IncludeUncategorized)
				require.Equal(t, "hello", *stub.filter.Search)
				require.True(t, *stub.filter.HasReminders)
			}
		})
	}
}
