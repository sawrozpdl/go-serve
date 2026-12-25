package jobs

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/pewssh/cafe-mgmt/api/internal/platform/health"
)

// errNoPlatformAdmin means the cross-tenant rollup has nobody to run as.
//
// platform_tenant_usage() self-gates on is_platform_admin(current_user_id()),
// so the job borrows the identity of a real platform admin — the same authority
// the console uses. The alternative would be a second, ungated copy of the
// function, which is a standing hole with no caller.
var errNoPlatformAdmin = errors.New("no platform admin exists to run the usage rollup as")

// SnapshotDay writes one tenant_health_daily row per live tenant for the given
// day. Returns how many rows it wrote.
//
// Idempotent by primary key: re-running for the same day updates in place, so a
// restart mid-run, a manual re-trigger, or two overlapping ticks all converge
// on the same result rather than duplicating or erroring.
//
// The per-day COUNTS come from the orders/shifts tables directly (they're a
// property of that specific day), but the STATUS is the live grade at the time
// of the run. That's deliberate: the digest diffs "what did we think yesterday"
// against "what do we think now", and re-deriving a historical grade would need
// a historical rollup we don't keep.
func (r *Runner) SnapshotDay(ctx context.Context, day time.Time) (int, error) {
	d := day.Format("2006-01-02")

	rows, err := r.pool.Query(ctx, `SELECT id FROM tenants WHERE deleted_at IS NULL`)
	if err != nil {
		return 0, err
	}
	tenants, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
	if err != nil {
		return 0, err
	}

	// One short transaction per café, each with that café's context set. orders,
	// shifts and tenant_members are row-level secured to the current tenant, so
	// the single cross-tenant query this used to be saw no rows at all as the app
	// role and recorded zeros every night without an error.
	perDay := make(map[uuid.UUID]dailyActivity, len(tenants))
	for _, id := range tenants {
		if err := r.withTenant(ctx, id, func(tx pgx.Tx) error {
			v, err := activityOn(ctx, tx, d)
			if errors.Is(err, pgx.ErrNoRows) {
				return nil // deleted since the list was read
			}
			perDay[id] = v
			return err
		}); err != nil {
			return 0, err
		}
	}

	graded, err := r.gradeAll(ctx)
	if err != nil {
		return 0, err
	}

	written := 0
	for id, v := range perDay {
		g, ok := graded[id]
		if !ok {
			continue
		}
		signals, err := json.Marshal(g.Signals)
		if err != nil {
			return written, err
		}
		// The tenant list was read at the top of this function, and a purge can
		// land between then and now. Guarding on EXISTS rather than letting the
		// foreign key fire matters a lot: the FK violation would abort the whole
		// run, so ONE café deleted at the wrong moment would silently cost every
		// other café its snapshot that night. A vanished tenant simply has no
		// health to record.
		//
		// EXISTS narrows the window but cannot close it: it reads the statement's
		// snapshot, while the FK check runs afterwards against the latest one, so a
		// delete committing in between still trips the constraint. That violation
		// means exactly "this tenant vanished", so it is skipped the same way.
		if _, err := r.pool.Exec(ctx, `
			INSERT INTO tenant_health_daily
				(tenant_id, day, orders, gross_cents, shifts_opened, shifts_closed,
				 active_members, status, signals, computed_at)
			SELECT $1, $2::date, $3, $4, $5, $6, $7, $8, $9, now()
			WHERE EXISTS (SELECT 1 FROM tenants WHERE id = $1)
			ON CONFLICT (tenant_id, day) DO UPDATE SET
				orders = EXCLUDED.orders, gross_cents = EXCLUDED.gross_cents,
				shifts_opened = EXCLUDED.shifts_opened, shifts_closed = EXCLUDED.shifts_closed,
				active_members = EXCLUDED.active_members, status = EXCLUDED.status,
				signals = EXCLUDED.signals, computed_at = now()
		`, id, d, v.orders, v.grossCents, v.shiftsOpened, v.shiftsClosed,
			v.activeMembers, string(g.Status), signals); err != nil {
			var pgErr *pgconn.PgError
			if errors.As(err, &pgErr) && pgErr.Code == "23503" &&
				pgErr.ConstraintName == "tenant_health_daily_tenant_id_fkey" {
				continue
			}
			return written, err
		}
		written++
	}
	return written, nil
}

// dailyActivity is what one café did on one of its own local days.
type dailyActivity struct {
	orders, shiftsOpened, shiftsClosed, activeMembers int
	grossCents                                        int64
}

// activityOn counts the current tenant's day, in the café's own timezone so a
// day boundary means what the café thinks it means. Needs app.tenant_id set.
func activityOn(ctx context.Context, tx pgx.Tx, day string) (dailyActivity, error) {
	var v dailyActivity
	err := tx.QueryRow(ctx, `
		SELECT (SELECT count(*)::int FROM orders o
		          WHERE o.tenant_id = t.id AND o.status = 'closed'
		            AND (o.closed_at AT TIME ZONE t.timezone)::date = $1::date),
		       (SELECT COALESCE(SUM(o.total_cents - o.tax_cents), 0)::bigint FROM orders o
		          WHERE o.tenant_id = t.id AND o.status = 'closed'
		            AND (o.closed_at AT TIME ZONE t.timezone)::date = $1::date),
		       (SELECT count(*)::int FROM shifts sh
		          WHERE sh.tenant_id = t.id
		            AND (sh.opened_at AT TIME ZONE t.timezone)::date = $1::date),
		       (SELECT count(*)::int FROM shifts sh
		          WHERE sh.tenant_id = t.id AND sh.closed_at IS NOT NULL
		            AND (sh.closed_at AT TIME ZONE t.timezone)::date = $1::date),
		       (SELECT count(*)::int FROM tenant_members tm
		          WHERE tm.tenant_id = t.id AND tm.status = 'active'
		            AND (tm.last_seen_at AT TIME ZONE t.timezone)::date = $1::date)
		FROM tenants t
		WHERE t.id = current_tenant_id() AND t.deleted_at IS NULL
	`, day).Scan(&v.orders, &v.grossCents, &v.shiftsOpened, &v.shiftsClosed, &v.activeMembers)
	return v, err
}

// gradeAll runs the live rollup and grades every tenant.
//
// The job pool connects as app_user, which is NOBYPASSRLS and has no
// app.user_id GUC set — and platform_tenant_usage() self-gates on
// is_platform_admin(current_user_id()). So the connection borrows a platform
// admin's identity for the read. That's the same authority the console would
// use; the alternative (a second, ungated copy of the function) would be a
// standing hole with no caller.
func (r *Runner) gradeAll(ctx context.Context) (map[uuid.UUID]health.Result, error) {
	conn, err := r.pool.Acquire(ctx)
	if err != nil {
		return nil, err
	}
	defer conn.Release()
	// Reset the GUC before the connection goes back in the pool: a pooled
	// connection carrying a stale app.user_id would silently grant the next
	// borrower that admin's identity. Registered here, not after the borrow
	// below, so it also covers the paths that set the GUC and then bail.
	defer func() {
		_, _ = conn.Exec(context.WithoutCancel(ctx), `SELECT set_config('app.user_id', '', false)`)
	}()

	// Borrow an admin identity, then CHECK it actually took.
	//
	// Selecting an admin and using it are two statements, and the row can be
	// revoked in between. platform_tenant_usage() self-gates on
	// is_platform_admin(current_user_id()) and returns an empty set — not an
	// error — to a caller who fails that gate, so a revocation landing in that
	// window produced zero graded tenants, zero snapshot rows, and a nil error:
	// the same silent nightly no-op the ErrNoRows branch below exists to
	// prevent. Verifying the identity closes that window, and retrying covers
	// the ordinary case where some OTHER admin is still valid.
	const attempts = 3
	for attempt := 0; ; attempt++ {
		var adminID uuid.UUID
		if err := conn.QueryRow(ctx,
			`SELECT user_id FROM platform_admins ORDER BY created_at LIMIT 1`).Scan(&adminID); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				// This used to return an empty map and a nil error, which meant the
				// nightly run wrote ZERO rows and reported success — silently, every
				// night, forever. A platform with no admins is a broken platform
				// (PLATFORM_ADMIN_EMAILS bootstraps one on first login), so say so
				// and let RunDaily route it to alert.Fire.
				return nil, errNoPlatformAdmin
			}
			return nil, err
		}
		if _, err := conn.Exec(ctx, `SELECT set_config('app.user_id', $1, false)`, adminID.String()); err != nil {
			return nil, err
		}
		var ok bool
		if err := conn.QueryRow(ctx, `SELECT is_platform_admin(current_user_id())`).Scan(&ok); err != nil {
			return nil, err
		}
		if ok {
			break
		}
		if attempt == attempts-1 {
			return nil, errNoPlatformAdmin
		}
	}

	ages := map[uuid.UUID]int{}
	ageRows, err := conn.Query(ctx, `
		SELECT id, GREATEST(0, EXTRACT(day FROM now() - created_at)::int)
		FROM tenants WHERE deleted_at IS NULL
	`)
	if err != nil {
		return nil, err
	}
	for ageRows.Next() {
		var id uuid.UUID
		var age int
		if err := ageRows.Scan(&id, &age); err != nil {
			ageRows.Close()
			return nil, err
		}
		ages[id] = age
	}
	ageRows.Close()
	if err := ageRows.Err(); err != nil {
		return nil, err
	}

	rows, err := conn.Query(ctx, `SELECT * FROM platform_tenant_usage(NULL)`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	now := time.Now()
	out := map[uuid.UUID]health.Result{}
	for rows.Next() {
		var (
			id                                 uuid.UUID
			lastOrder, lastShift, openShift    *time.Time
			orders7d, prev28d                  int
			gross                              int64
			operatingDays, closedDays, members int
			menuItems                          int
			adoption                           health.Adoption
		)
		if err := rows.Scan(&id, &lastOrder, &orders7d, &prev28d, &gross, &lastShift,
			&openShift, &operatingDays, &closedDays, &members, &menuItems, &adoption); err != nil {
			return nil, err
		}
		out[id] = health.Compute(now, health.Signals{
			TenantAgeDays:     ages[id],
			LastOrderClosedAt: lastOrder,
			Orders7d:          orders7d,
			OrdersPrev28d:     prev28d,
			OperatingDays7d:   operatingDays,
			ShiftClosedDays7d: closedDays,
			OpenShiftSince:    openShift,
			ActiveMembers7d:   members,
			MenuItemCount:     menuItems,
			Adoption:          adoption,
		})
	}
	return out, rows.Err()
}
