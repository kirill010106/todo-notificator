package get

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/render"
	"github.com/kirill010106/todo-notificator/internal/domain"
	"github.com/kirill010106/todo-notificator/internal/http-server/apiresponse"
	"github.com/kirill010106/todo-notificator/internal/http-server/helpers"
	resp "github.com/kirill010106/todo-notificator/internal/lib/api/response"
	"github.com/kirill010106/todo-notificator/internal/lib/sl"
	"github.com/kirill010106/todo-notificator/internal/storage"
)

const (
	defaultLimit = 20
	maxLimit     = 100
)

type TaskGetter interface {
	GetTasks(ctx context.Context, userID int64, limit, offset int, filter domain.TaskFilter) ([]domain.Task, int, error)
}

type Pagination struct {
	Limit  int `json:"limit"`
	Offset int `json:"offset"`
	Total  int `json:"total"`
}
type Response struct {
	resp.Response
	Tasks      []domain.Task `json:"tasks,omitzero"`
	Pagination Pagination    `json:"pagination"`
}

func New(log *slog.Logger, taskGetter TaskGetter) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		const op = "handlers.tasks.get.New"

		l, userID, ok := helpers.LoggerWithAuth(w, r, log, op)
		if !ok {
			return
		}

		limit, offset, err := parsePagination(r)
		if err != nil {
			l.Info("invalid pagination params", sl.Err(err))
			apiresponse.Write(w, r, apiresponse.Problem{Status: http.StatusBadRequest, Code: apiresponse.ValidationError, Message: "invalid pagination params"}, apiresponse.Compatibility{})
			return
		}

		filter, err := parseFilter(r)
		if err != nil {
			l.Info("invalid filter params", sl.Err(err))
			apiresponse.Write(w, r, apiresponse.Problem{Status: http.StatusBadRequest, Code: apiresponse.ValidationError, Message: err.Error()}, apiresponse.Compatibility{})
			return
		}

		tasks, total, err := taskGetter.GetTasks(r.Context(), userID, limit, offset, filter)

		if err != nil {

			if errors.Is(err, storage.ErrTaskNotFound) {
				l.Info("tasks not found")
				apiresponse.Write(w, r, apiresponse.Problem{Status: http.StatusNotFound, Code: apiresponse.NotFound, Message: "tasks not found"}, apiresponse.Compatibility{})
				return
			}
			l.Error("failed to get tasks", sl.Err(err))
			apiresponse.Write(w, r, apiresponse.Problem{Status: http.StatusInternalServerError, Code: apiresponse.InternalError, Message: "failed to get tasks"}, apiresponse.Compatibility{})
			return
		}

		l.Info("tasks retrieved successfully", slog.Int("task_count", len(tasks)))

		render.Status(r, http.StatusOK)
		render.JSON(w, r, Response{
			Response: resp.OK(),
			Tasks:    tasks,
			Pagination: Pagination{
				Limit:  limit,
				Offset: offset,
				Total:  total,
			},
		})
	}
}

func parsePagination(r *http.Request) (limit, offset int, err error) {
	limit = defaultLimit
	offset = 0

	if raw := r.URL.Query().Get("limit"); raw != "" {
		v, e := strconv.Atoi(raw)
		if e != nil || v <= 0 {
			return 0, 0, errors.New("invalid limit")
		}
		if v > maxLimit {
			v = maxLimit
		}
		limit = v
	}

	if raw := r.URL.Query().Get("offset"); raw != "" {
		v, e := strconv.Atoi(raw)
		if e != nil || v < 0 {
			return 0, 0, errors.New("invalid offset")
		}
		offset = v
	}

	return limit, offset, nil
}

func parseFilter(r *http.Request) (domain.TaskFilter, error) {
	var filter domain.TaskFilter
	for name, target := range map[string]**time.Time{"deadline_from": &filter.DeadlineFrom, "deadline_before": &filter.DeadlineBefore} {
		if raw := r.URL.Query().Get(name); raw != "" {
			value, err := time.Parse(time.RFC3339, raw)
			if err != nil {
				return filter, errors.New("invalid " + name + ", expected RFC3339")
			}
			*target = &value
		}
	}
	if raw := r.URL.Query().Get("has_deadline"); raw != "" {
		value, err := strconv.ParseBool(raw)
		if err != nil {
			return filter, errors.New("invalid has_deadline")
		}
		filter.HasDeadline = &value
	}
	if filter.HasDeadline != nil && !*filter.HasDeadline && (filter.DeadlineFrom != nil || filter.DeadlineBefore != nil) {
		return filter, errors.New("date range requires has_deadline=true")
	}
	if filter.DeadlineFrom != nil && filter.DeadlineBefore != nil && !filter.DeadlineFrom.Before(*filter.DeadlineBefore) {
		return filter, errors.New("deadline_from must precede deadline_before")
	}

	if raw := r.URL.Query().Get("status"); raw != "" {
		if raw != "all" && !domain.ValidTaskStatuses[raw] {
			return filter, errors.New("invalid status filter, must be one of: all, pending, done, burnt")
		}
		filter.Status = &raw
	}

	if raw := r.URL.Query().Get("search"); raw != "" {
		filter.Search = &raw
	}

	if raw := r.URL.Query().Get("category_id"); raw != "" {
		catID, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || catID <= 0 {
			return filter, errors.New("invalid category_id filter")
		}
		filter.CategoryID = &catID
	}

	if raw, ok := r.URL.Query()["category_ids"]; ok {
		if len(raw) != 1 {
			return filter, errors.New("category_ids must be one CSV parameter")
		}
		ids := strings.Split(raw[0], ",")
		if len(ids) > 100 {
			return filter, errors.New("category_ids supports at most 100 IDs")
		}
		seen := map[int64]bool{}
		for _, rawID := range ids {
			id, err := strconv.ParseInt(rawID, 10, 64)
			if err != nil || id <= 0 {
				return filter, errors.New("invalid category_ids")
			}
			if !seen[id] {
				filter.CategoryIDs = append(filter.CategoryIDs, id)
				seen[id] = true
			}
		}
	}
	if raw, ok := r.URL.Query()["has_reminders"]; ok {
		if len(raw) != 1 || (raw[0] != "true" && raw[0] != "false") {
			return filter, errors.New("invalid has_reminders")
		}
		value := raw[0] == "true"
		filter.HasReminders = &value
	}
	if raw, ok := r.URL.Query()["include_uncategorized"]; ok {
		if len(raw) != 1 || (raw[0] != "true" && raw[0] != "false") {
			return filter, errors.New("invalid include_uncategorized")
		}
		filter.IncludeUncategorized = raw[0] == "true"
	}
	if filter.CategoryID != nil && (len(filter.CategoryIDs) > 0 || filter.IncludeUncategorized) {
		return filter, errors.New("category_id cannot be combined with category_ids or include_uncategorized=true")
	}

	if raw := r.URL.Query().Get("sort_by"); raw != "" {
		filter.SortBy = &raw
	}

	if raw := r.URL.Query().Get("order"); raw != "" {
		filter.Order = &raw
	}

	return filter, nil
}
