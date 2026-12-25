package api

import (
	"context"
	"errors"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/pewssh/cafe-mgmt/api/internal/appctx"
)

// Row locks for the two things several devices change at once: an open bill and
// an open shift.
//
// "Is it still open?" is only a safe question while holding the row. Asked with
// a plain SELECT, the answer can be out of date by the time the write lands: a
// waiter's extra momo goes onto a bill the counter has just settled, or a cash
// payment lands on a shift whose expected figure is already stamped.
//
// Order of acquisition, everywhere: owner, credit account or order first, then
// the shift. Nothing takes them the other way round, so they cannot deadlock.

// lockOrder locks an order for the rest of the request and returns its status.
// pgx.ErrNoRows when it doesn't exist in this tenant.
func lockOrder(ctx context.Context, tx pgx.Tx, orderID uuid.UUID) (string, error) {
	var status string
	err := tx.QueryRow(ctx, `SELECT status::text FROM orders WHERE id = $1 FOR UPDATE`, orderID).Scan(&status)
	return status, err
}

// lockOpenShiftID is findOpenShiftID for anything about to write to the drawer.
// The share lock lets any number of tills take money at the same time and makes
// CloseShift wait for them; once a close has committed, the row no longer
// matches and this reports no open shift.
func lockOpenShiftID(ctx context.Context) (uuid.UUID, error) {
	var id uuid.UUID
	err := appctx.Tx(ctx).QueryRow(ctx,
		`SELECT id FROM shifts WHERE closed_at IS NULL LIMIT 1 FOR SHARE`).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return uuid.Nil, nil
	}
	return id, err
}

// lockShift takes the same share lock on one known shift. Call it before
// reading closed_at to decide whether that shift's rows may still change. A
// missing shift is not an error here; the caller's own read reports it.
func lockShift(ctx context.Context, tx pgx.Tx, shiftID uuid.UUID) error {
	_, err := tx.Exec(ctx, `SELECT 1 FROM shifts WHERE id = $1 FOR SHARE`, shiftID)
	return err
}

// lockShiftOf is lockShift for the shift a row belongs to. `table` is always a
// literal from this package, never input.
func lockShiftOf(ctx context.Context, tx pgx.Tx, table string, rowID uuid.UUID) error {
	_, err := tx.Exec(ctx,
		`SELECT 1 FROM shifts WHERE id = (SELECT shift_id FROM `+table+` WHERE id = $1) FOR SHARE`, rowID)
	return err
}
