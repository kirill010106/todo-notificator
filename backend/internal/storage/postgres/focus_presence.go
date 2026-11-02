package postgres

import (
	"context"
	"database/sql"
)

// Expiry is committed separately from a command so a rejected late command
// cannot roll back the interruption and revive the session.
func (s *Storage) ExpireFocus(ctx context.Context, user int64) error {
	return s.withUserTx(ctx, user, func(tx *sql.Tx) error {
		return expireFocusTx(ctx, tx, user)
	})
}

func expireFocusTx(ctx context.Context, tx sqlExecutor, user int64) error {
	_, err := tx.ExecContext(ctx, `UPDATE pomodoro_sessions SET status='abandoned', completed_at=presence_expires_at, interruption_reason='connection_lost'
 WHERE user_id=$1 AND status='active' AND presence_expires_at<=clock_timestamp()
 AND presence_expires_at<started_at+duration_minutes*INTERVAL '1 minute'`, user)
	return err
}

// Only the specified live session can be renewed; an old tab cannot renew a new one.
func (s *Storage) ConfirmFocusPresence(ctx context.Context, user, session, abandoned int64) error {
	return s.withUserTx(ctx, user, func(tx *sql.Tx) error {
		if err := expireFocusTx(ctx, tx, user); err != nil {
			return err
		}

		if abandoned != 0 {
			if _, err := tx.ExecContext(ctx, `UPDATE pomodoro_sessions SET status='abandoned',completed_at=clock_timestamp(),interruption_reason='logout' WHERE user_id=$1 AND id=$2 AND status='active'`, user, abandoned); err != nil {
				return err
			}
		}
		if session == 0 {
			return nil
		}
		_, err := tx.ExecContext(ctx, `UPDATE pomodoro_sessions SET presence_expires_at=clock_timestamp()+INTERVAL '60 seconds'
   WHERE user_id=$1 AND id=$2 AND status='active' AND presence_expires_at>clock_timestamp()`, user, session)
		return err
	})
}

// Logout locks the user before tokens and commits the interruption with revocation.
// Deletion is scoped to this user; a supplied token cannot revoke another account.
func (s *Storage) LogoutWithFocus(ctx context.Context, user int64, token string, all bool) error {
	return s.withUserTx(ctx, user, func(tx *sql.Tx) error {
		var ownsToken bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM refresh_tokens WHERE user_id=$1 AND token_hash=$2)`, user, refreshTokenHash(token)).Scan(&ownsToken); err != nil {
			return err
		}
		// A stale token may revoke all devices with valid access auth, but cannot interrupt a newer focus.
		if ownsToken {
			if _, err := tx.ExecContext(ctx, `UPDATE pomodoro_sessions SET status='abandoned', completed_at=clock_timestamp(), interruption_reason='logout' WHERE user_id=$1 AND status='active'`, user); err != nil {
				return err
			}
		}
		if all {
			_, err := tx.ExecContext(ctx, `DELETE FROM refresh_tokens WHERE user_id=$1`, user)
			return err
		}
		_, err := tx.ExecContext(ctx, `DELETE FROM refresh_tokens WHERE user_id=$1 AND token_hash=$2`, user, refreshTokenHash(token))
		return err
	})
}
