package postgres

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/kirill010106/todo-notificator/internal/domain"
	"github.com/kirill010106/todo-notificator/internal/storage"
)

// StartPomodoroSession creates a new active Pomodoro session.
// If the user already has an active session, storage.ErrSessionActive is returned.
func (s *Storage) StartPomodoroSession(ctx context.Context, userID int64, taskID *int64) (*domain.PomodoroSession, error) {
	session := &domain.PomodoroSession{}
	err := s.withUserTx(ctx, userID, func(tx *sql.Tx) error {
		txctx := context.WithValue(ctx, transactionKey{}, userTransaction{tx, userID})
		if err := s.syncFocus(txctx, userID); err != nil {
			return err
		}
		if taskID != nil {
			if _, err := lockTask(ctx, tx, userID, *taskID); err != nil {
				return err
			}
		}
		var activeID int64
		err := tx.QueryRowContext(ctx, "SELECT id from pomodoro_sessions WHERE user_id = $1 AND status = $2", userID, domain.PomodoroStatusActive).Scan(&activeID)
		if err == nil {
			return storage.ErrSessionActive
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO focus_states(user_id) VALUES($1) ON CONFLICT(user_id) DO UPDATE SET recovery_ends_at=NULL,recovery_task_id=NULL`, userID); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, `INSERT INTO pomodoro_sessions (user_id, task_id, status, started_at, duration_minutes, breaks_used, created_at)
            VALUES ($1, $2, $3, NOW(), 25, 0, NOW())
            RETURNING id, user_id, task_id, status, started_at, duration_minutes, breaks_used, created_at`,
			userID, taskID, domain.PomodoroStatusActive).Scan(
			&session.ID, &session.UserID, &session.TaskID, &session.Status, &session.StartedAt,
			&session.DurationMinutes, &session.BreaksUsed, &session.CreatedAt)
	})
	if err != nil {
		return nil, fmt.Errorf("storage.postgres.StartPomodoroSession: %w", err)
	}
	return session, nil
}

func (s *Storage) GetActivePomodoroSession(ctx context.Context, userID int64) (*domain.PomodoroSession, error) {
	const op = "storage.postgres.GetActivePomodoroSession"

	query := `
        SELECT id, user_id, task_id, status, started_at, duration_minutes, breaks_used, created_at
        FROM pomodoro_sessions 
        WHERE user_id = $1 AND status = $2 AND (presence_expires_at > clock_timestamp() OR presence_expires_at >= started_at + duration_minutes * INTERVAL '1 minute')
    `

	session := &domain.PomodoroSession{}
	err := s.executor(ctx).QueryRowContext(ctx, query, userID, domain.PomodoroStatusActive).Scan(
		&session.ID,
		&session.UserID,
		&session.TaskID,
		&session.Status,
		&session.StartedAt,
		&session.DurationMinutes,
		&session.BreaksUsed,
		&session.CreatedAt,
	)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("%s: %w", op, storage.ErrSessionNotFound)
		}
		return nil, fmt.Errorf("%s: %w", op, err)
	}

	return session, nil
}

func (s *Storage) AddPomodoroBreak(ctx context.Context, userID int64, sessionID int64) error {
	const op = "storage.postgres.AddPomodoroBreak"

	return s.withUserTx(ctx, userID, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, `WITH interrupted AS (
			UPDATE pomodoro_sessions SET status='abandoned',completed_at=CURRENT_TIMESTAMP,
			breaks_used=1,break_started_at=CURRENT_TIMESTAMP,break_ends_at=CURRENT_TIMESTAMP+INTERVAL '5 minutes'
			WHERE id=$1 AND user_id=$2 AND status='active' AND breaks_used=0
			AND started_at + duration_minutes * INTERVAL '1 minute' > CURRENT_TIMESTAMP
			AND presence_expires_at > clock_timestamp() RETURNING task_id
		) INSERT INTO focus_states(user_id,recovery_ends_at,recovery_task_id,break_kind)
		SELECT $2,CURRENT_TIMESTAMP+INTERVAL '5 minutes',task_id,'extra_break' FROM interrupted
		ON CONFLICT(user_id) DO UPDATE SET recovery_ends_at=EXCLUDED.recovery_ends_at,
		recovery_task_id=EXCLUDED.recovery_task_id,break_kind='extra_break'`, sessionID, userID)
		if err != nil {
			return fmt.Errorf("%s: %w", op, err)
		}
		affected, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if affected == 0 {
			return storage.ErrBreakExhausted
		}
		return nil
	})
}

func (s *Storage) StopPomodoroSession(ctx context.Context, userID int64, sessionID int64, finalStatus string) error {
	const op = "storage.postgres.StopPomodoroSession"

	query := `
        UPDATE pomodoro_sessions 
        SET status = $1, completed_at = NOW() 
        WHERE id = $2 AND status = $3 AND user_id = $4
    `

	res, err := s.DB.ExecContext(ctx, query, finalStatus, sessionID, domain.PomodoroStatusActive, userID)
	if err != nil {
		return fmt.Errorf("%s: %w", op, err)
	}

	affected, err := res.RowsAffected()
	if err != nil {
		return fmt.Errorf("%s: %w", op, err)
	}
	if affected == 0 {
		return fmt.Errorf("%s: %w", op, storage.ErrSessionNotFound)
	}

	return nil
}

func (s *Storage) DeletePomodoroSession(ctx context.Context, userID int64, sessionID int64) error {
	const op = "storage.postgres.DeletePomodoroSession"

	query := "DELETE FROM pomodoro_sessions WHERE id = $1 AND user_id = $2 AND status = $3"
	res, err := s.DB.ExecContext(ctx, query, sessionID, userID, domain.PomodoroStatusActive)
	if err != nil {
		return fmt.Errorf("%s: %w", op, err)
	}

	rows, err := res.RowsAffected()
	if err != nil {
		return fmt.Errorf("%s: %w", op, err)
	}
	if rows == 0 {
		return storage.ErrSessionNotFound
	}
	return nil
}
