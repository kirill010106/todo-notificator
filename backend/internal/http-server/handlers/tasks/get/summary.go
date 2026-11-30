package get

import (
	"context"
	"github.com/go-chi/render"
	"github.com/kirill010106/todo-notificator/internal/domain"
	"github.com/kirill010106/todo-notificator/internal/http-server/apiresponse"
	"github.com/kirill010106/todo-notificator/internal/http-server/helpers"
	"github.com/kirill010106/todo-notificator/internal/lib/sl"
	"log/slog"
	"net/http"
)

type SummaryGetter interface {
	GetTaskSummary(context.Context, int64, domain.TaskFilter) (domain.TaskSummary, error)
}

func NewSummary(log *slog.Logger, getter SummaryGetter) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		l, userID, ok := helpers.LoggerWithAuth(w, r, log, "handlers.tasks.summary")
		if !ok {
			return
		}
		for _, name := range []string{"status", "deadline_from", "deadline_before", "has_deadline", "limit", "offset", "sort_by", "order"} {
			if r.URL.Query().Has(name) {
				apiresponse.Write(w, r, apiresponse.Problem{Status: 400, Code: apiresponse.ValidationError, Message: "unsupported summary parameter: " + name}, apiresponse.Compatibility{})
				return
			}
		}
		filter, err := parseFilter(r)
		if err != nil {
			apiresponse.Write(w, r, apiresponse.Problem{Status: 400, Code: apiresponse.ValidationError, Message: err.Error()}, apiresponse.Compatibility{})
			return
		}
		summary, err := getter.GetTaskSummary(r.Context(), userID, filter)
		if err != nil {
			l.Error("failed to get task summary", sl.Err(err))
			apiresponse.Write(w, r, apiresponse.Problem{Status: 500, Code: apiresponse.InternalError, Message: "failed to get task summary"}, apiresponse.Compatibility{})
			return
		}
		render.JSON(w, r, summary)
	}
}
