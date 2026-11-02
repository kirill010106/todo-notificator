package postgres

import (
	"context"
	"database/sql"
	"errors"
	"github.com/kirill010106/todo-notificator/internal/domain"
	"github.com/kirill010106/todo-notificator/internal/storage"
	"math"
	"time"
)

func (s *Storage) GetFocusState(ctx context.Context, userID int64) (domain.FocusState, error) {
	var result domain.FocusState
	err := s.withUserTx(ctx, userID, func(tx *sql.Tx) error {
		snapshot := context.WithValue(ctx, transactionKey{}, userTransaction{tx, userID})
		if err := s.syncFocus(snapshot, userID); err != nil {
			return err
		}
		var err error
		result, err = s.getFocusState(snapshot, userID)
		return err
	})
	return result, err
}

// Settle one elapsed interval; absence never starts another working interval.
func (s *Storage) syncFocus(ctx context.Context, userID int64) error {
	if err := expireFocusTx(ctx, s.executor(ctx), userID); err != nil {
		return err
	}
	var id int64
	err := s.executor(ctx).QueryRowContext(ctx, `SELECT id FROM pomodoro_sessions WHERE user_id=$1 AND status='active'
		AND started_at + duration_minutes * INTERVAL '1 minute' <= CURRENT_TIMESTAMP`, userID).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	return s.FinishPomodoroSession(ctx, userID, id, domain.PomodoroStatusCompleted, false)
}

func (s *Storage) getFocusState(ctx context.Context, userID int64) (domain.FocusState, error) {
	db := s.executor(ctx)
	state := domain.FocusState{Phase: "idle", AvailableActions: []string{"start"}}
	if err := db.QueryRowContext(ctx, `SELECT CURRENT_TIMESTAMP`).Scan(&state.ServerNow); err != nil {
		return state, err
	}
	var interruption domain.FocusInterruption
	err := db.QueryRowContext(ctx, `SELECT id,COALESCE(interruption_reason,'connection_lost') FROM pomodoro_sessions
  WHERE user_id=$1 AND (interruption_reason IS NOT NULL OR (status='active' AND presence_expires_at<=clock_timestamp() AND presence_expires_at<started_at+duration_minutes*INTERVAL '1 minute')) ORDER BY id DESC LIMIT 1`, userID).Scan(&interruption.SessionID, &interruption.Reason)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return state, err
	}
	if err == nil {
		state.LastInterruption = &interruption
	}
	var recovery *time.Time
	var breakKind string
	err = db.QueryRowContext(ctx, `SELECT completed_in_cycle,recovery_ends_at,break_kind FROM focus_states WHERE user_id=$1`, userID).Scan(&state.CompletedInCycle, &recovery, &breakKind)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return state, err
	}
	session, err := s.GetActivePomodoroSession(ctx, userID)
	if err != nil && !errors.Is(err, storage.ErrSessionNotFound) {
		return state, err
	}
	if session == nil {
		if recovery != nil {
			state.Phase = breakKind
			state.PhaseEndsAt = recovery
			state.AvailableActions = []string{"resume", "finish_rest"}
		}
		return state, nil
	}
	state.Session = session
	state.Phase = "focus"
	if session.StartedAt == nil {
		return state, errors.New("active session has no start timestamp")
	}
	end := session.StartedAt.Add(time.Duration(session.DurationMinutes) * time.Minute)
	state.PhaseEndsAt = &end
	state.RemainingWorkSeconds = int(math.Max(0, math.Min(float64(session.DurationMinutes*60), math.Ceil(end.Sub(state.ServerNow).Seconds()))))
	cancelUntil := session.StartedAt.Add(30 * time.Second)
	state.CancelUntil = &cancelUntil
	state.AvailableActions = []string{"complete_session", "abandon"}
	if state.ServerNow.Before(cancelUntil) {
		state.AvailableActions = append(state.AvailableActions, "cancel")
	}
	if session.TaskID != nil {
		state.AvailableActions = append(state.AvailableActions, "complete_task")
	}
	if session.BreaksUsed == 0 {
		state.AvailableActions = append(state.AvailableActions, "take_break")
	}
	return state, nil
}

func (s *Storage) ResumeFocus(ctx context.Context, userID int64) error {
	return s.withUserTx(ctx, userID, func(tx *sql.Tx) error {
		txctx := context.WithValue(ctx, transactionKey{}, userTransaction{tx, userID})
		focus, err := s.GetFocusState(txctx, userID)
		if err != nil {
			return err
		}
		if focus.Phase != "recovery_break" && focus.Phase != "extra_break" {
			return &domain.ContractError{Code: "FOCUS_NOT_ON_BREAK", Message: "Нет перерыва для продолжения", Status: 409}
		}
		var taskID *int64
		if err := tx.QueryRowContext(ctx, `SELECT recovery_task_id FROM focus_states WHERE user_id=$1`, userID).Scan(&taskID); err != nil {
			return err
		}
		// Completed or burnt tasks are not selected for the next focus session.
		if taskID != nil {
			var status string
			if err := tx.QueryRowContext(ctx, `SELECT status FROM tasks WHERE id=$1 AND user_id=$2`, *taskID, userID).Scan(&status); err != nil && !errors.Is(err, sql.ErrNoRows) {
				return err
			}
			if status != domain.TaskStatusPending {
				taskID = nil
			}
		}
		_, err = s.StartPomodoroSession(txctx, userID, taskID)
		return err
	})
}
func (s *Storage) FinishFocusRest(ctx context.Context, userID int64) error {
	return s.withUserTx(ctx, userID, func(tx *sql.Tx) error {
		txctx := context.WithValue(ctx, transactionKey{}, userTransaction{tx, userID})
		focus, err := s.GetFocusState(txctx, userID)
		if err != nil {
			return err
		}
		if focus.Phase != "recovery_break" && focus.Phase != "extra_break" {
			return &domain.ContractError{Code: "FOCUS_NOT_ON_BREAK", Message: "Нет перерыва для завершения", Status: 409}
		}
		_, err = tx.ExecContext(ctx, `UPDATE focus_states SET recovery_ends_at=NULL,recovery_task_id=NULL WHERE user_id=$1`, userID)
		return err
	})
}
func (s *Storage) updateFocusAfterFinish(ctx context.Context, tx *sql.Tx, userID int64, taskID *int64, action string, eligible bool, endedAt time.Time) error {
	if action != domain.PomodoroStatusCompleted || !eligible {
		_, err := tx.ExecContext(ctx, `UPDATE focus_states SET recovery_ends_at=NULL,recovery_task_id=NULL WHERE user_id=$1`, userID)
		return err
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO focus_states(user_id,completed_in_cycle,recovery_ends_at,recovery_task_id,break_kind)
        VALUES($1,1,$3::timestamptz+INTERVAL '5 minutes',$2,'recovery_break')
        ON CONFLICT(user_id) DO UPDATE SET
        completed_in_cycle=(focus_states.completed_in_cycle+1)%4,
        recovery_ends_at=$3::timestamptz+CASE WHEN focus_states.completed_in_cycle=3 THEN INTERVAL '15 minutes' ELSE INTERVAL '5 minutes' END,
        recovery_task_id=$2,break_kind='recovery_break'`, userID, taskID, endedAt)
	return err
}

// A mistaken start can be cancelled for 30 seconds, using database time.
func (s *Storage) CancelPomodoroSession(ctx context.Context, user, id int64) error {
	return s.withUserTx(ctx, user, func(tx *sql.Tx) error {
		var status string
		var allowed bool
		err := tx.QueryRowContext(ctx, `SELECT status,clock_timestamp()<started_at+INTERVAL '30 seconds' FROM pomodoro_sessions WHERE id=$1 AND user_id=$2 FOR UPDATE`, id, user).Scan(&status, &allowed)
		if errors.Is(err, sql.ErrNoRows) {
			return &domain.ContractError{Code: "SESSION_NOT_FOUND", Message: "Сессия уже закончена или не найдена", Status: 404}
		}
		if err != nil {
			return err
		}
		if status != "active" || !allowed {
			return &domain.ContractError{Code: "CANCEL_WINDOW_EXPIRED", Message: "Отменить без последствий можно только в первые 30 секунд. Используй завершение сессии", Status: 409}
		}
		_, err = tx.ExecContext(ctx, `UPDATE pomodoro_sessions SET status='cancelled',completed_at=clock_timestamp() WHERE id=$1 AND user_id=$2`, id, user)
		return err
	})
}
