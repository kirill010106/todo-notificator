package postgres

import (
	"context"
	"fmt"
	"github.com/kirill010106/todo-notificator/internal/domain"
	"time"
)

func (s *Storage) GetTaskSummary(ctx context.Context, userID int64, filter domain.TaskFilter) (domain.TaskSummary, error) {
	var result domain.TaskSummary
	err := s.withReadSnapshot(ctx, userID, func(snapshot context.Context) error {
		zone, err := s.GetTimezone(snapshot, userID)
		if err != nil {
			return err
		}
		location, err := time.LoadLocation(zone)
		if err != nil {
			return err
		}
		if err := s.executor(snapshot).QueryRowContext(snapshot, `SELECT CURRENT_TIMESTAMP`).Scan(&result.ServerNow); err != nil {
			return err
		}
		result.Timezone = zone
		local := result.ServerNow.In(location)
		result.DayStart = time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, location)
		result.DayEnd = result.DayStart.AddDate(0, 0, 1)
		pending := domain.TaskStatusPending
		filter.Status = &pending
		filter.DeadlineFrom, filter.DeadlineBefore, filter.HasDeadline = nil, nil, nil
		where, args := taskWhere(userID, filter)
		startArg, endArg := len(args)+1, len(args)+2
		args = append(args, result.DayStart, result.DayEnd)
		query := fmt.Sprintf(`SELECT COUNT(*), COUNT(*) FILTER(WHERE deadline < $%d),
   COUNT(*) FILTER(WHERE deadline >= $%d AND deadline < $%d),
   COUNT(*) FILTER(WHERE deadline >= $%d), COUNT(*) FILTER(WHERE deadline IS NULL)
   FROM tasks WHERE %s`, startArg, startArg, endArg, endArg, where)
		return s.executor(snapshot).QueryRowContext(snapshot, query, args...).Scan(&result.Counts.All, &result.Counts.Overdue, &result.Counts.Today, &result.Counts.Upcoming, &result.Counts.Undated)
	})
	return result, err
}
