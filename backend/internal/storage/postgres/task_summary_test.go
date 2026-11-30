package postgres

import (
	"context"
	"errors"
	"github.com/DATA-DOG/go-sqlmock"
	"github.com/kirill010106/todo-notificator/internal/domain"
	"github.com/stretchr/testify/require"
	"testing"
	"time"
)

func TestTaskSummaryProfileCalendarDSTAndFailures(t *testing.T) {
	for _, tc := range []struct {
		name, stamp string
		hours       int
	}{
		{"spring forward", "2026-03-08T12:00:00Z", 23},
		{"fall back", "2026-11-01T12:00:00Z", 25},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db, mock, err := sqlmock.New()
			require.NoError(t, err)
			defer db.Close()
			now, err := time.Parse(time.RFC3339, tc.stamp)
			require.NoError(t, err)
			zone := "America/New_York"
			location, err := time.LoadLocation(zone)
			require.NoError(t, err)
			local := now.In(location)
			start := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, location)
			end := start.AddDate(0, 0, 1)
			mock.ExpectBegin()
			mock.ExpectQuery("SELECT timezone FROM users").WithArgs(int64(42)).WillReturnRows(sqlmock.NewRows([]string{"timezone"}).AddRow(zone))
			mock.ExpectQuery("SELECT CURRENT_TIMESTAMP").WillReturnRows(sqlmock.NewRows([]string{"now"}).AddRow(now))
			mock.ExpectQuery("SELECT COUNT").WithArgs(int64(42), "pending", start, end).WillReturnRows(sqlmock.NewRows([]string{"all", "overdue", "today", "upcoming", "undated"}).AddRow(120, 1, 100, 18, 1))
			mock.ExpectCommit()
			s := &Storage{DB: db}
			summary, err := s.GetTaskSummary(context.Background(), 42, domain.TaskFilter{})
			require.NoError(t, err)
			require.Equal(t, 120, summary.Counts.All)
			require.Equal(t, time.Duration(tc.hours)*time.Hour, summary.DayEnd.Sub(summary.DayStart))
			require.Equal(t, 0, summary.DayStart.Hour())
			require.Equal(t, 0, summary.DayEnd.Hour())
			require.Equal(t, now, summary.ServerNow)
			require.NoError(t, mock.ExpectationsWereMet())
		})
	}
	t.Run("aggregate failure rolls back snapshot", func(t *testing.T) {
		db, mock, err := sqlmock.New()
		require.NoError(t, err)
		defer db.Close()
		mock.ExpectBegin()
		mock.ExpectQuery("SELECT timezone FROM users").WillReturnRows(sqlmock.NewRows([]string{"timezone"}).AddRow("UTC"))
		mock.ExpectQuery("SELECT CURRENT_TIMESTAMP").WillReturnRows(sqlmock.NewRows([]string{"now"}).AddRow(time.Now()))
		mock.ExpectQuery("SELECT COUNT").WillReturnError(errors.New("query failed"))
		mock.ExpectRollback()
		_, err = (&Storage{DB: db}).GetTaskSummary(context.Background(), 42, domain.TaskFilter{})
		require.ErrorContains(t, err, "query failed")
		require.NoError(t, mock.ExpectationsWereMet())
	})
}
