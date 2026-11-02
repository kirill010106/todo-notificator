-- +goose Up
ALTER TABLE focus_states ADD COLUMN break_kind TEXT NOT NULL DEFAULT 'recovery_break'
    CHECK (break_kind IN ('extra_break', 'recovery_break'));

-- Existing interrupted intervals must not later earn a full-focus reward.
INSERT INTO focus_states(user_id,recovery_ends_at,recovery_task_id,break_kind)
SELECT user_id,break_ends_at,task_id,'extra_break'
FROM pomodoro_sessions WHERE status='active' AND break_started_at IS NOT NULL
ON CONFLICT(user_id) DO UPDATE SET recovery_ends_at=EXCLUDED.recovery_ends_at,
    recovery_task_id=EXCLUDED.recovery_task_id,break_kind='extra_break';
UPDATE pomodoro_sessions SET status='abandoned',completed_at=break_started_at
WHERE status='active' AND break_started_at IS NOT NULL;

-- +goose Down
ALTER TABLE focus_states DROP COLUMN break_kind;
