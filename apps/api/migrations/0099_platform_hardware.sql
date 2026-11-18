-- +goose Up
-- +goose StatementBegin

-- =========================================================================
-- 0099 — Hardware we buy and resell (printers, cash drawers, …).
--
-- The platform buys stock (two printers at Rs 6,000 each) and sells it on to
-- cafés (Rs 10,000 each). The books need to say: we made Rs 8,000, and the
-- money is in the bank. Until now the only place to put the purchase was an
-- expense, which booked a Rs 12,000 loss the day the printers arrived and no
-- profit at all when they sold.
--
-- The model is perpetual inventory at weighted-average cost:
--
--   * Buying stock moves money out of a company account (or a person's
--     collected cash, or their own pocket) and INTO stock on hand — an asset,
--     not an expense. Trading profit is unaffected by a purchase.
--   * Selling books revenue at the sale price and cost of goods sold at the
--     average cost of what is on hand at that moment. That cost is
--     SNAPSHOTTED on the sale row, so a later, dearer purchase never rewrites
--     an old sale's profit. It is stored as the sale's TOTAL cost, not a unit
--     cost: three printers bought for Rs 100.00 cost 33.33 each, and a rounded
--     unit cost would leave a paisa of "stock" behind once all three sold.
--     Selling the last unit takes exactly the cost that is left.
--
-- Stock on hand is never stored; like cash holdings (0060) it is derived:
--   units = Σ purchased qty − Σ sold qty
--   cost  = Σ purchased qty × unit cost − Σ sale cost_cents
--
-- Money movements reuse the existing ledgers rather than inventing parallel
-- ones. A purchase paid from someone's collected cash is an 'expense'-kind
-- custody row; a sale paid in cash is a 'collection'-kind custody row. The two
-- link CHECKs on platform_cash_entries are widened so each of those kinds
-- names exactly one source record, keeping the enum (and holdingExpr) as is.
-- =========================================================================

-- What we stock. One row per model, not per unit.
CREATE TABLE platform_products (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL CHECK (btrim(name) <> ''),
  sku         text NOT NULL DEFAULT '',
  note        text NOT NULL DEFAULT '',
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX platform_products_name_uniq ON platform_products (lower(name));

-- Stock in. Funded exactly like a platform expense (0060/0087).
CREATE TABLE platform_stock_purchases (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id        uuid NOT NULL REFERENCES platform_products(id) ON DELETE RESTRICT,
  qty               integer NOT NULL CHECK (qty > 0),
  unit_cost_cents   bigint NOT NULL CHECK (unit_cost_cents > 0),
  currency          text NOT NULL DEFAULT 'NPR',
  occurred_on       date NOT NULL,
  vendor            text NOT NULL DEFAULT '',
  note              text NOT NULL DEFAULT '',
  paid_from         text NOT NULL
    CHECK (paid_from IN ('bank', 'wallet', 'person_cash', 'out_of_pocket')),
  paid_by_person_id uuid REFERENCES platform_people(id) ON DELETE RESTRICT,
  recorded_by       uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  deleted_at        timestamptz,
  -- Both person-funded kinds name the person; the account kinds must not.
  CONSTRAINT platform_stock_purchases_paid_from_valid
    CHECK ((paid_from IN ('person_cash', 'out_of_pocket')) = (paid_by_person_id IS NOT NULL))
);
CREATE INDEX platform_stock_purchases_product_idx
  ON platform_stock_purchases (product_id) WHERE deleted_at IS NULL;

-- Stock out, to a café (or to nobody in particular, e.g. a walk-in sale).
CREATE TABLE platform_hardware_sales (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id             uuid NOT NULL REFERENCES platform_products(id) ON DELETE RESTRICT,
  qty                    integer NOT NULL CHECK (qty > 0),
  -- Zero is allowed: a printer bundled free with a plan is a sale at a loss.
  unit_price_cents       bigint NOT NULL CHECK (unit_price_cents >= 0),
  -- Cost of goods sold for the whole line, at the weighted-average cost of
  -- stock on hand when it was recorded. Written once, never re-derived.
  cost_cents             bigint NOT NULL CHECK (cost_cents >= 0),
  currency               text NOT NULL DEFAULT 'NPR',
  tenant_id              uuid REFERENCES tenants(id) ON DELETE SET NULL,
  received_into          text NOT NULL CHECK (received_into IN ('bank', 'wallet', 'cash')),
  collected_by_person_id uuid REFERENCES platform_people(id) ON DELETE RESTRICT,
  occurred_on            date NOT NULL,
  note                   text NOT NULL DEFAULT '',
  recorded_by            uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at             timestamptz NOT NULL DEFAULT now(),
  deleted_at             timestamptz,
  -- Cash always has a holder, so hardware money can never become the
  -- "untracked cash" that pre-0060 subscription payments are.
  CONSTRAINT platform_hardware_sales_collector_valid
    CHECK ((received_into = 'cash') = (collected_by_person_id IS NOT NULL))
);
CREATE INDEX platform_hardware_sales_product_idx
  ON platform_hardware_sales (product_id) WHERE deleted_at IS NULL;
CREATE INDEX platform_hardware_sales_tenant_idx
  ON platform_hardware_sales (tenant_id) WHERE tenant_id IS NOT NULL;

-- Custody ledger: a collection may come from a hardware sale, and a cash
-- spend may be a stock purchase.
ALTER TABLE platform_cash_entries
  ADD COLUMN stock_purchase_id uuid REFERENCES platform_stock_purchases(id) ON DELETE RESTRICT,
  ADD COLUMN hardware_sale_id  uuid REFERENCES platform_hardware_sales(id)  ON DELETE RESTRICT;

ALTER TABLE platform_cash_entries
  DROP CONSTRAINT platform_cash_collection_link,
  DROP CONSTRAINT platform_cash_expense_link;
ALTER TABLE platform_cash_entries
  -- A collection names exactly one source: a subscription payment or a sale.
  ADD CONSTRAINT platform_cash_collection_link
    CHECK ((kind = 'collection') = (num_nonnulls(payment_id, hardware_sale_id) = 1)),
  -- A cash spend names exactly one thing it bought: an expense or stock.
  ADD CONSTRAINT platform_cash_expense_link
    CHECK ((kind = 'expense') = (num_nonnulls(expense_id, stock_purchase_id) = 1));

-- One custody row per sale, ever — the same guarantee payments have.
CREATE UNIQUE INDEX platform_cash_entries_hardware_sale_uniq
  ON platform_cash_entries (hardware_sale_id) WHERE hardware_sale_id IS NOT NULL;

-- Soft-deleted, so UPDATE but no DELETE.
GRANT SELECT, INSERT, UPDATE ON platform_products         TO app;
GRANT SELECT, INSERT, UPDATE ON platform_stock_purchases  TO app;
GRANT SELECT, INSERT, UPDATE ON platform_hardware_sales   TO app;

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin

-- Fails if any custody row points at hardware — deliberately: dropping it
-- would silently change somebody's cash holding.
ALTER TABLE platform_cash_entries
  DROP CONSTRAINT platform_cash_collection_link,
  DROP CONSTRAINT platform_cash_expense_link;
DROP INDEX IF EXISTS platform_cash_entries_hardware_sale_uniq;
ALTER TABLE platform_cash_entries
  DROP COLUMN hardware_sale_id,
  DROP COLUMN stock_purchase_id;
ALTER TABLE platform_cash_entries
  ADD CONSTRAINT platform_cash_collection_link
    CHECK ((kind = 'collection') = (payment_id IS NOT NULL)),
  ADD CONSTRAINT platform_cash_expense_link
    CHECK ((kind = 'expense') = (expense_id IS NOT NULL));

DROP TABLE IF EXISTS platform_hardware_sales;
DROP TABLE IF EXISTS platform_stock_purchases;
DROP TABLE IF EXISTS platform_products;

-- +goose StatementEnd
