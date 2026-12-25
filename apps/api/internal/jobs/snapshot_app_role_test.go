package jobs

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"
)

// The nightly counts were zero for every café on every day: the job runs as the
// app role, which row-level security shows nothing without a tenant context.
// The other snapshot tests use a superuser pool and could never notice.
func TestSnapshotDay_CountsAsTheAppRole(t *testing.T) {
	r := briefRunner(t)
	tenantID := seedTenant(t, "App Role Cafe")
	ctx := context.Background()
	var userID uuid.UUID
	if err := pool.QueryRow(ctx, `SELECT id FROM users LIMIT 1`).Scan(&userID); err != nil {
		t.Skip("no users in the database")
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO orders (tenant_id, status, opened_by_user_id, opened_at, closed_at, subtotal_cents, tax_cents, total_cents)
		VALUES ($1, 'closed', $2, now() - interval '1 day', now() - interval '1 day', 1000, 100, 1100)`, tenantID, userID); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO shifts (tenant_id, opened_by_user_id, opened_at, opening_float_cents)
		VALUES ($1, $2, now() - interval '1 day', 0)`, tenantID, userID); err != nil {
		t.Fatal(err)
	}
	yesterday := time.Now().AddDate(0, 0, -1)
	if _, err := r.SnapshotDay(ctx, yesterday); err != nil {
		t.Fatal(err)
	}
	var orders, shifts int
	var gross int64
	if err := pool.QueryRow(ctx, `
		SELECT orders, gross_cents, shifts_opened FROM tenant_health_daily WHERE tenant_id = $1 AND day = $2::date`,
		tenantID, yesterday.Format("2006-01-02")).Scan(&orders, &gross, &shifts); err != nil {
		t.Fatal(err)
	}
	if orders != 1 || gross != 1000 || shifts != 1 {
		t.Errorf("orders = %d, gross = %d, shifts = %d; want 1, 1000, 1", orders, gross, shifts)
	}
}
