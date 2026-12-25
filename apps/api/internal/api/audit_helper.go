package api

import (
	"context"
	"encoding/json"
	"log/slog"

	"github.com/pewssh/cafe-mgmt/api/internal/alert"
	"github.com/pewssh/cafe-mgmt/api/internal/appctx"
	"github.com/pewssh/cafe-mgmt/api/internal/storage"
)

// auditEvent inserts a row into the legacy audit_events table inside the
// current request tx. Auditing is best-effort, not blocking:
// a failure is alerted rather than returned. The richer audit/audit.go layer covers structured rows; this
// helper preserves the older lightweight call sites until they migrate.
func auditEvent(ctx context.Context, action, entityType, entityID string, meta map[string]any) {
	t, ok := appctx.TenantFromContext(ctx)
	if !ok {
		return
	}
	user, _ := appctx.UserFromContext(ctx)
	tx := appctx.Tx(ctx)
	metaJSON, _ := json.Marshal(meta)
	if metaJSON == nil {
		metaJSON = []byte("{}")
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO audit_events (tenant_id, actor_user_id, action, entity_type, entity_id, meta)
		VALUES ($1, $2, $3, $4, $5, $6)
	`, t.ID, user.ID, action, entityType, entityID, metaJSON); err != nil {
		alert.Fire(ctx, slog.LevelError, "audit_event.write_failed", err, "action", action)
	}
}

// deleteBlob removes a stored file that no row points at any more. The request
// has already succeeded or failed on its own terms, so a storage error doesn't
// change the answer, but nothing will ever retry it, so it is alerted.
func deleteBlob(ctx context.Context, store storage.Storage, key string) {
	if err := store.Delete(context.WithoutCancel(ctx), key); err != nil {
		alert.Fire(ctx, slog.LevelWarn, "storage.blob_orphaned", err, "key", key)
	}
}
