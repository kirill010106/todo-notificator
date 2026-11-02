-- +goose Up
ALTER TABLE pomodoro_sessions
    ADD COLUMN presence_expires_at TIMESTAMPTZ NOT NULL DEFAULT (clock_timestamp() + INTERVAL '60 seconds'),
    ADD COLUMN interruption_reason TEXT;

-- +goose Down
ALTER TABLE pomodoro_sessions DROP COLUMN interruption_reason, DROP COLUMN presence_expires_at;
