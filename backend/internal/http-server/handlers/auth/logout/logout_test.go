package logout

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/kirill010106/todo-notificator/internal/domain"
	"github.com/kirill010106/todo-notificator/internal/http-server/middleware/auth"
	"github.com/kirill010106/todo-notificator/internal/lib/jwt"
	"github.com/stretchr/testify/require"
	"time"
)

type mockRevoker struct {
	deleteErr error
	allErr    error
}

func (m mockRevoker) LogoutWithFocus(ctx context.Context, user int64, token string, all bool) error {
	if all {
		return m.allErr
	}
	return m.deleteErr
}
func authenticated(handler http.HandlerFunc) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		token, _ := jwt.NewAccessToken(domain.User{ID: 42}, "test", time.Hour)
		r.Header.Set("Authorization", "Bearer "+token)
		auth.New("test")(handler).ServeHTTP(w, r)
	})
}

func TestLogout_SingleDeviceSuccess(t *testing.T) {
	h := New(slog.New(slog.DiscardHandler), mockRevoker{})

	body := `{"refresh_token":"abc"}`
	req := httptest.NewRequest(http.MethodPost, "/logout", strings.NewReader(body))
	w := httptest.NewRecorder()

	authenticated(h).ServeHTTP(w, req)

	require.Equal(t, http.StatusNoContent, w.Code)
}

func TestLogout_InvalidBody(t *testing.T) {
	h := New(slog.New(slog.DiscardHandler), mockRevoker{})

	req := httptest.NewRequest(http.MethodPost, "/logout", strings.NewReader("{"))
	w := httptest.NewRecorder()

	authenticated(h).ServeHTTP(w, req)

	require.Equal(t, http.StatusBadRequest, w.Code)
}

func TestLogout_InternalError(t *testing.T) {
	h := New(slog.New(slog.DiscardHandler), mockRevoker{deleteErr: errors.New("db")})

	body := `{"refresh_token":"abc"}`
	req := httptest.NewRequest(http.MethodPost, "/logout", strings.NewReader(body))
	w := httptest.NewRecorder()

	authenticated(h).ServeHTTP(w, req)

	require.Equal(t, http.StatusInternalServerError, w.Code)
}

func TestLogout_RequiresAuthenticatedUser(t *testing.T) {
	h := New(slog.New(slog.DiscardHandler), mockRevoker{})

	body := `{"refresh_token":"abc"}`
	req := httptest.NewRequest(http.MethodPost, "/logout", strings.NewReader(body))
	w := httptest.NewRecorder()

	h.ServeHTTP(w, req)

	require.Equal(t, http.StatusUnauthorized, w.Code)
}
