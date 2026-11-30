-- +goose Up
ALTER TABLE tasks ADD COLUMN completed_at TIMESTAMPTZ;

-- +goose Down
ALTER TABLE tasks DROP COLUMN completed_at;
