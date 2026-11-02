//go:build integration

package postgres

import (
	"context"
	"fmt"
	"sync"
	"testing"
	"time"

	todonotificator "github.com/kirill010106/todo-notificator"
	"github.com/kirill010106/todo-notificator/internal/domain"
	"github.com/pressly/goose/v3"
	"github.com/stretchr/testify/require"
	"github.com/testcontainers/testcontainers-go"
	tcpostgres "github.com/testcontainers/testcontainers-go/modules/postgres"
	"github.com/testcontainers/testcontainers-go/wait"
)

func TestFocusLifecycle(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	pg, err := tcpostgres.Run(ctx, "postgres:16-alpine", tcpostgres.WithDatabase("focus_tests"), tcpostgres.WithUsername("postgres"), tcpostgres.WithPassword("postgres"),
		testcontainers.WithWaitStrategy(wait.ForLog("database system is ready to accept connections").WithOccurrence(2)))
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, pg.Terminate(context.Background())) })
	dsn, err := pg.ConnectionString(ctx, "sslmode=disable")
	require.NoError(t, err)
	s, err := New(dsn)
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, s.Close()) })
	goose.SetBaseFS(todonotificator.MigrationsFS)
	require.NoError(t, goose.SetDialect("postgres"))
	require.NoError(t, goose.Up(s.DB, "migrations"))
	index := 0
	user := func() int64 {
		index++
		id, err := s.SaveUser(ctx, fmt.Sprintf("focus%d@test.local", index), []byte("test"))
		require.NoError(t, err)
		return id
	}
	age := func(id int64, interval string) {
		_, err := s.DB.ExecContext(ctx, `UPDATE pomodoro_sessions SET started_at=CURRENT_TIMESTAMP-$2::interval WHERE id=$1`, id, interval)
		require.NoError(t, err)
	}
	assertReward := func(t *testing.T, id int64, xp, coins, count int) {
		t.Helper()
		var gotXP, gotCount, gotCoins int
		require.NoError(t, s.DB.QueryRowContext(ctx, `SELECT COALESCE(points,0),COALESCE(total_pomodoros,0) FROM user_stats WHERE user_id=$1`, id).Scan(&gotXP, &gotCount))
		require.NoError(t, s.DB.QueryRowContext(ctx, `SELECT (data->>'coins')::bigint FROM reward_wallets WHERE user_id=$1`, id).Scan(&gotCoins))
		require.Equal(t, xp, gotXP)
		require.Equal(t, count, gotCount)
		require.Equal(t, coins, gotCoins)
	}
	t.Run("early break closes interval and resumes a new one even after expiry", func(t *testing.T) {
		u := user()
		session, err := s.StartPomodoroSession(ctx, u, nil)
		require.NoError(t, err)
		age(session.ID, "20 minutes")
		require.NoError(t, s.AddPomodoroBreak(ctx, u, session.ID))
		state, err := s.GetFocusState(ctx, u)
		require.NoError(t, err)
		require.Equal(t, "extra_break", state.Phase)
		require.Nil(t, state.Session)
		require.Zero(t, state.CompletedInCycle)
		var status string
		require.NoError(t, s.DB.QueryRowContext(ctx, `SELECT status FROM pomodoro_sessions WHERE id=$1`, session.ID).Scan(&status))
		require.Equal(t, "abandoned", status)
		_, err = s.DB.ExecContext(ctx, `UPDATE focus_states SET recovery_ends_at=CURRENT_TIMESTAMP-INTERVAL '1 hour' WHERE user_id=$1`, u)
		require.NoError(t, err)
		require.NoError(t, s.ResumeFocus(ctx, u))
		state, err = s.GetFocusState(ctx, u)
		require.NoError(t, err)
		require.Equal(t, "focus", state.Phase)
		require.NotEqual(t, session.ID, state.Session.ID)
		require.InDelta(t, 1500, state.RemainingWorkSeconds, 2)
		var entries int
		require.NoError(t, s.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM reward_ledger WHERE user_id=$1`, u).Scan(&entries))
		require.Zero(t, entries)
	})
	t.Run("completion uses planned boundaries and awards once across clients", func(t *testing.T) {
		u := user()
		session, err := s.StartPomodoroSession(ctx, u, nil)
		require.NoError(t, err)
		age(session.ID, "1 hour")
		var wg sync.WaitGroup
		errors := make(chan error, 6)
		for i := 0; i < 6; i++ {
			wg.Add(1)
			go func() { defer wg.Done(); _, err := s.GetFocusState(ctx, u); errors <- err }()
		}
		wg.Wait()
		close(errors)
		for err := range errors {
			require.NoError(t, err)
		}
		state, err := s.GetFocusState(ctx, u)
		require.NoError(t, err)
		require.Equal(t, "recovery_break", state.Phase)
		require.Nil(t, state.Session)
		require.True(t, state.PhaseEndsAt.Before(state.ServerNow))
		var seconds float64
		require.NoError(t, s.DB.QueryRowContext(ctx, `SELECT EXTRACT(EPOCH FROM completed_at-started_at) FROM pomodoro_sessions WHERE id=$1`, session.ID).Scan(&seconds))
		require.Equal(t, 1500.0, seconds)
		assertReward(t, u, 20, 60, 1)
		require.Error(t, s.AddPomodoroBreak(ctx, u, session.ID))
		require.NoError(t, s.ResumeFocus(ctx, u))
		assertReward(t, u, 20, 60, 1)
	})
	t.Run("presence deadline and planned completion reconcile in either request order", func(t *testing.T) {
		for _, connectedUntilEnd := range []bool{false, true} {
			for _, presenceFirst := range []bool{false, true} {
				t.Run(fmt.Sprintf("connected_until_end=%t/presence_first=%t", connectedUntilEnd, presenceFirst), func(t *testing.T) {
					u := user()
					session, err := s.StartPomodoroSession(ctx, u, nil)
					require.NoError(t, err)
					// Both deadlines are historical; only their order determines the reward.
					gap := "-1 second"
					if connectedUntilEnd {
						gap = "1 second"
					}
					_, err = s.DB.ExecContext(ctx, `UPDATE pomodoro_sessions SET started_at=CURRENT_TIMESTAMP-INTERVAL '1 hour',
						presence_expires_at=CURRENT_TIMESTAMP-INTERVAL '35 minutes'+$2::interval WHERE id=$1`, session.ID, gap)
					require.NoError(t, err)
					if presenceFirst {
						require.NoError(t, s.ConfirmFocusPresence(ctx, u, session.ID, 0))
					} else {
						_, err = s.GetFocusState(ctx, u)
						require.NoError(t, err)
					}
					require.NoError(t, s.ExpireFocus(ctx, u))
					state, err := s.GetFocusState(ctx, u)
					require.NoError(t, err)
					require.NoError(t, s.ConfirmFocusPresence(ctx, u, session.ID, 0))
					require.Error(t, s.FinishPomodoroSession(ctx, u, session.ID, "completed", false))
					if connectedUntilEnd {
						require.Equal(t, "recovery_break", state.Phase)
						require.Nil(t, state.LastInterruption)
						assertReward(t, u, 20, 60, 1)
					} else {
						require.Equal(t, "idle", state.Phase)
						require.Equal(t, "connection_lost", state.LastInterruption.Reason)
						var entries int
						require.NoError(t, s.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM reward_ledger WHERE user_id=$1`, u).Scan(&entries))
						require.Zero(t, entries)
					}
				})
			}
		}
	})

	t.Run("full interval alone increments cycle and fourth rest is long", func(t *testing.T) {
		u := user()
		for i := 1; i <= 4; i++ {
			session, err := s.StartPomodoroSession(ctx, u, nil)
			require.NoError(t, err)
			age(session.ID, "25 minutes 1 second")
			state, err := s.GetFocusState(ctx, u)
			require.NoError(t, err)
			require.Equal(t, i%4, state.CompletedInCycle)
			want := 299.0
			if i == 4 {
				want = 899
			}
			require.InDelta(t, want, state.PhaseEndsAt.Sub(state.ServerNow).Seconds(), 3)
		}
		assertReward(t, u, 80, 90, 4)
	})
	t.Run("24 minutes cannot earn focus but task reward is independent", func(t *testing.T) {
		u := user()
		task, err := s.SaveTask(ctx, domain.Task{UserID: u, Title: "Task", Status: "pending"})
		require.NoError(t, err)
		session, err := s.StartPomodoroSession(ctx, u, &task)
		require.NoError(t, err)
		age(session.ID, "24 minutes")
		require.NoError(t, s.FinishPomodoroSession(ctx, u, session.ID, "completed", true))
		assertReward(t, u, 10, 55, 0)
		state, err := s.GetFocusState(ctx, u)
		require.NoError(t, err)
		require.Equal(t, "idle", state.Phase)
		loaded, err := s.GetTask(ctx, u, task)
		require.NoError(t, err)
		require.Equal(t, "done", loaded.Status)
	})
	t.Run("elapsed interval counts regardless of stop intent", func(t *testing.T) {
		u := user()
		session, err := s.StartPomodoroSession(ctx, u, nil)
		require.NoError(t, err)
		age(session.ID, "25 minutes")
		require.NoError(t, s.FinishPomodoroSession(ctx, u, session.ID, "abandoned", false))
		assertReward(t, u, 20, 60, 1)
	})
	t.Run("error saving rest rolls back completion wallet and stats", func(t *testing.T) {
		u := user()
		session, err := s.StartPomodoroSession(ctx, u, nil)
		require.NoError(t, err)
		age(session.ID, "25 minutes")
		_, err = s.DB.ExecContext(ctx, `CREATE FUNCTION fail_focus_rest() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test failure'; END $$;
		CREATE TRIGGER fail_focus_rest BEFORE UPDATE ON focus_states FOR EACH ROW EXECUTE FUNCTION fail_focus_rest()`)
		require.NoError(t, err)
		_, err = s.GetFocusState(ctx, u)
		require.Error(t, err)
		var status string
		require.NoError(t, s.DB.QueryRowContext(ctx, `SELECT status FROM pomodoro_sessions WHERE id=$1`, session.ID).Scan(&status))
		require.Equal(t, "active", status)
		var count int
		require.NoError(t, s.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM reward_ledger WHERE user_id=$1`, u).Scan(&count))
		require.Zero(t, count)
		_, err = s.DB.ExecContext(ctx, `DROP TRIGGER fail_focus_rest ON focus_states; DROP FUNCTION fail_focus_rest()`)
		require.NoError(t, err)
		_, err = s.GetFocusState(ctx, u)
		require.NoError(t, err)
		assertReward(t, u, 20, 60, 1)
	})
	t.Run("interruption before deadline cannot later be completed", func(t *testing.T) {
		u := user()
		session, err := s.StartPomodoroSession(ctx, u, nil)
		require.NoError(t, err)
		age(session.ID, "24 minutes")
		require.NoError(t, s.AddPomodoroBreak(ctx, u, session.ID))
		age(session.ID, "1 hour")
		_, err = s.GetFocusState(ctx, u)
		require.NoError(t, err)
		require.Error(t, s.FinishPomodoroSession(ctx, u, session.ID, "completed", false))
		var entries int
		require.NoError(t, s.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM reward_ledger WHERE user_id=$1`, u).Scan(&entries))
		require.Zero(t, entries)
	})
	t.Run("migration closes legacy interrupted intervals without rewards", func(t *testing.T) {
		require.NoError(t, goose.DownTo(s.DB, "migrations", 27))
		u := user()
		var id int64
		require.NoError(t, s.DB.QueryRowContext(ctx, `INSERT INTO pomodoro_sessions(user_id,status,started_at,duration_minutes,breaks_used,break_started_at,break_ends_at)
		VALUES($1,'active',CURRENT_TIMESTAMP-INTERVAL '20 minutes',25,1,CURRENT_TIMESTAMP-INTERVAL '1 minute',CURRENT_TIMESTAMP+INTERVAL '4 minutes') RETURNING id`, u).Scan(&id))
		require.NoError(t, goose.Up(s.DB, "migrations"))
		state, err := s.GetFocusState(ctx, u)
		require.NoError(t, err)
		require.Nil(t, state.Session)
		require.Equal(t, "extra_break", state.Phase)
		var status string
		require.NoError(t, s.DB.QueryRowContext(ctx, `SELECT status FROM pomodoro_sessions WHERE id=$1`, id).Scan(&status))
		require.Equal(t, "abandoned", status)
		var entries int
		require.NoError(t, s.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM reward_ledger WHERE user_id=$1`, u).Scan(&entries))
		require.Zero(t, entries)
	})
}
