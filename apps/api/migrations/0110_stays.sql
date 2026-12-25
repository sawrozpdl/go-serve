-- +goose Up
-- +goose StatementBegin

-- =========================================================================
-- 0110 — Stays: rooms for a small lodge that also runs a restaurant.
--
-- (0100-0109 are reserved by the IRD e-billing branch.)
--
-- WHAT IT IS
--
-- Rooms, who is in them, food ordered to them, and one bill at the end. It is
-- not a hotel system: no booking calendar, no channel sync, no ID documents.
--
-- A STAY RUNS ON A PRIVATE CREDIT ACCOUNT
--
-- Checking in opens a house_tabs row that belongs to the stay. Charging a meal
-- to the room is the existing credit payment; collecting at checkout is the
-- existing credit collection. So every money rule already written holds for
-- rooms with no second ledger: food is a sale on the day it was served, the
-- money is counted when it arrives, and the accuracy checks cover both. Someone
-- who leaves without paying simply becomes an ordinary credit customer
-- (left_on_credit), account and history intact.
--
-- NIGHTS ARE ORDINARY BILLS
--
-- A night is an order line, so it needs a menu item. That item (and its "Rooms"
-- category) is created soft-deleted, which every menu, picker, import and
-- branch sync already filters out, and found again by system_key. Reports read
-- deleted items' history on purpose, so room income shows as its own category.
--
-- NO FOREIGN KEY HERE IS "RESTRICT"
--
-- 0064 is what happens otherwise: purging or deleting a cafe fails on the one
-- table nobody remembered. Rooms are only ever soft-deleted by the app.
-- =========================================================================

CREATE TABLE stay_rooms (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name       text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 40),
  room_type  text NOT NULL DEFAULT '' CHECK (char_length(room_type) <= 40),
  rate_cents bigint NOT NULL DEFAULT 0 CHECK (rate_cents >= 0),
  sort       integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE UNIQUE INDEX stay_rooms_name_uniq ON stay_rooms (tenant_id, lower(name)) WHERE deleted_at IS NULL;

CREATE TABLE stays (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id              uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  room_id                uuid NOT NULL REFERENCES stay_rooms(id) ON DELETE CASCADE,
  house_tab_id           uuid NOT NULL UNIQUE REFERENCES house_tabs(id) ON DELETE CASCADE,
  guest_name             text NOT NULL CHECK (char_length(btrim(guest_name)) BETWEEN 1 AND 80),
  guest_phone            text NOT NULL DEFAULT '',
  guests                 integer NOT NULL DEFAULT 1 CHECK (guests BETWEEN 1 AND 50),
  -- What THIS guest pays per night: agreed at check-in, so a later change to
  -- the room's price does not reprice somebody already in it.
  rate_cents             bigint NOT NULL CHECK (rate_cents >= 0),
  note                   text NOT NULL DEFAULT '',
  checked_in_at          timestamptz NOT NULL DEFAULT now(),
  expected_checkout      date,
  checked_in_by_user_id  uuid NOT NULL REFERENCES users(id),
  checked_out_at         timestamptz,
  checked_out_by_user_id uuid REFERENCES users(id),
  -- Left owing money: the account now belongs in Credit like any other.
  left_on_credit         boolean NOT NULL DEFAULT false,
  cancelled_at           timestamptz,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT stays_one_ending CHECK (checked_out_at IS NULL OR cancelled_at IS NULL),
  CONSTRAINT stays_credit_after_checkout CHECK (NOT left_on_credit OR checked_out_at IS NOT NULL)
);
CREATE UNIQUE INDEX stays_one_guest_per_room ON stays (room_id) WHERE checked_out_at IS NULL AND cancelled_at IS NULL;
CREATE INDEX stays_tenant_idx ON stays (tenant_id, checked_in_at DESC);

ALTER TABLE orders ADD COLUMN stay_id uuid REFERENCES stays(id) ON DELETE SET NULL;
CREATE INDEX orders_stay_idx ON orders (stay_id) WHERE stay_id IS NOT NULL;

ALTER TABLE menu_items ADD COLUMN system_key text;
CREATE UNIQUE INDEX menu_items_system_key_uniq ON menu_items (tenant_id, system_key) WHERE system_key IS NOT NULL;

CREATE TRIGGER stay_rooms_updated_at BEFORE UPDATE ON stay_rooms FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER stays_updated_at BEFORE UPDATE ON stays FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE stay_rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE stay_rooms FORCE ROW LEVEL SECURITY;
CREATE POLICY stay_rooms_isolation ON stay_rooms
  USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());
ALTER TABLE stays ENABLE ROW LEVEL SECURITY;
ALTER TABLE stays FORCE ROW LEVEL SECURITY;
CREATE POLICY stays_isolation ON stays
  USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());

-- No DELETE: a room is retired and a stay is cancelled, neither disappears.
GRANT SELECT, INSERT, UPDATE ON stay_rooms, stays TO app;

-- Existing cafes' built-in roles; new cafes get these from permissions.json.
-- Additive, so customised roles keep their edits. 'owner' already holds '*:*'.
-- Harmless while the feature is off, which it is unless switched on per cafe.
INSERT INTO role_permissions (role_id, permission)
SELECT r.id, p.permission
FROM roles r
JOIN (VALUES ('manager', 'stay:*'), ('waiter', 'stay:read')) AS p(role_key, permission) ON p.role_key = r.key
WHERE r.is_system
ON CONFLICT DO NOTHING;

-- +goose StatementEnd

-- The three catalog functions below are 0065's bodies plus the new tables.
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION clone_tables()
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT ARRAY[
    'outlets',
    'menu_categories',
    'menu_items',
    'menu_modifier_groups',
    'menu_modifiers',
    'menu_item_modifier_groups',
    'menu_category_modifier_groups',
    'inventory_items',
    'pack_rules',
    'menu_item_inventory_link',
    'modifier_inventory_link',
    'service_tables',
    'house_tabs',
    'stay_rooms',
    'stays',
    'cafe_owners',
    'expense_categories',
    'staff',
    'staff_documents',
    'roles',
    'role_permissions',
    'tenant_members',
    'tenant_member_roles',
    'shifts',
    'orders',
    'order_items',
    'order_item_modifiers',
    'order_adjustments',
    'expenses',
    'expense_allocations',
    'payments',
    'house_tab_settlements',
    'stock_movements',
    'cash_drops',
    'account_transfers',
    'owner_ledger',
    'owner_cash_entries',
    'staff_pay',
    -- Engage CONFIG only. engage_tiers.menu_item_id remaps through
    -- _clonemap_menu_items because menu_items is already in this list.
    'engage_campaigns',
    'engage_tiers'
  ]
$function$;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION purge_tenant_data(p_tenant uuid, p_scopes text[])
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  total bigint := 0;
  n     bigint;
  s     text[] := p_scopes;
  drop_tenant boolean := 'everything' = ANY(p_scopes);
BEGIN
  IF drop_tenant THEN
    s := ARRAY['logs','transactions','menu','tables','house_tabs','owners','inventory','staff','engage'];
  END IF;

  -- Catalog scopes RESTRICT-reference transaction rows; force 'transactions'.
  IF ('menu' = ANY(s) OR 'tables' = ANY(s) OR 'house_tabs' = ANY(s) OR 'owners' = ANY(s))
     AND NOT ('transactions' = ANY(s)) THEN
    s := array_append(s, 'transactions');
  END IF;

  -- 'engage' needs NO forcing rule in either direction, and that is by design
  -- rather than by luck. The lesson of 0064 was that a RESTRICT reference from a
  -- new table into an old one silently breaks purge for normal cafés, so this
  -- module's references outward were all chosen to be harmless:
  --   engage_redemptions -> orders            ON DELETE CASCADE
  --   engage_redemptions -> order_adjustments ON DELETE SET NULL
  --   engage_redemptions -> order_items       ON DELETE SET NULL
  --   engage_tiers/codes -> menu_items        ON DELETE SET NULL
  -- So purging 'transactions' or 'menu' without 'engage' cannot raise an FK
  -- error. Keeping the scopes independent also means purging transactions does
  -- not silently destroy the owner's campaign CONFIG, which forcing would.

  IF 'logs' = ANY(s) THEN
    DELETE FROM audit_events WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
    DELETE FROM audit_log    WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  END IF;

  -- Runs before 'transactions' so the redemption rows go explicitly rather than
  -- by cascade from orders — the row counts stay honest either way.
  -- Child-first within the module: contacts -> redemptions -> codes -> sessions
  -- -> scans -> tiers -> campaigns.
  IF 'engage' = ANY(s) THEN
    DELETE FROM engage_contacts    WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
    DELETE FROM engage_redemptions WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
    DELETE FROM engage_codes       WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
    DELETE FROM engage_sessions    WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
    DELETE FROM engage_scans       WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
    DELETE FROM engage_tiers       WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
    DELETE FROM engage_campaigns   WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  END IF;

  IF 'transactions' = ANY(s) THEN
    DELETE FROM owner_cash_entries WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
    DELETE FROM owner_ledger WHERE tenant_id = p_tenant AND (is_correction OR parent_loan_id IS NOT NULL); GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
    DELETE FROM owner_ledger WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
    DELETE FROM house_tab_settlements WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
    DELETE FROM orders WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n; -- cascades order_items (-> order_item_modifiers), order_adjustments, payments
    -- A stay is a transaction, and so is the private account it ran on: left
    -- behind, that account would turn up in Credit under the guest's name.
    DELETE FROM house_tabs WHERE id IN (SELECT house_tab_id FROM stays WHERE tenant_id = p_tenant); GET DIAGNOSTICS n = ROW_COUNT; total := total + n; -- cascades stays
    DELETE FROM staff_pay WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n; -- references expenses
    DELETE FROM account_transfers WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
    DELETE FROM cash_drops WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n; -- references expenses
    DELETE FROM expenses WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n; -- cascades expense_allocations
    DELETE FROM shifts WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  END IF;

  IF 'menu' = ANY(s) THEN
    DELETE FROM menu_items WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n; -- cascades menu_item_inventory_link, menu_item_modifier_groups
    DELETE FROM menu_categories WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n; -- cascades menu_category_modifier_groups
    DELETE FROM menu_modifier_groups WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n; -- cascades menu_modifiers -> modifier_inventory_link
  END IF;

  IF 'tables' = ANY(s) THEN
    DELETE FROM service_tables WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
    DELETE FROM stay_rooms WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  END IF;

  IF 'house_tabs' = ANY(s) THEN
    DELETE FROM house_tabs WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  END IF;

  IF 'owners' = ANY(s) THEN
    DELETE FROM cafe_owners WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  END IF;

  IF 'inventory' = ANY(s) THEN
    DELETE FROM modifier_inventory_link WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
    DELETE FROM menu_item_inventory_link WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
    DELETE FROM inventory_items WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n; -- cascades pack_rules, stock_movements
  END IF;

  IF 'staff' = ANY(s) THEN
    DELETE FROM staff WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n; -- cascades staff_documents, staff_pay
  END IF;

  IF drop_tenant THEN
    DELETE FROM tenants WHERE id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  END IF;

  RETURN total;
END;
$function$;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION tenant_data_counts(p_tenant uuid)
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT jsonb_build_object(
    'logs',
      (SELECT count(*) FROM audit_log    WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM audit_events WHERE tenant_id = p_tenant),
    'transactions',
      (SELECT count(*) FROM orders               WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM stays                WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM order_items          WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM order_item_modifiers WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM order_adjustments    WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM payments             WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM shifts               WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM cash_drops           WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM account_transfers    WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM house_tab_settlements WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM expenses             WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM expense_allocations  WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM owner_ledger         WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM owner_cash_entries   WHERE tenant_id = p_tenant),
    'menu',
      (SELECT count(*) FROM menu_items                    WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM menu_categories               WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM menu_modifier_groups          WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM menu_modifiers                WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM menu_item_modifier_groups     WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM menu_category_modifier_groups WHERE tenant_id = p_tenant),
    'tables',      (SELECT count(*) FROM service_tables WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM stay_rooms WHERE tenant_id = p_tenant),
    'house_tabs',  (SELECT count(*) FROM house_tabs     WHERE tenant_id = p_tenant),
    'owners',      (SELECT count(*) FROM cafe_owners    WHERE tenant_id = p_tenant),
    'inventory',
      (SELECT count(*) FROM inventory_items          WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM pack_rules               WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM stock_movements          WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM menu_item_inventory_link WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM modifier_inventory_link  WHERE tenant_id = p_tenant),
    'staff',
      (SELECT count(*) FROM staff           WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM staff_documents WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM staff_pay       WHERE tenant_id = p_tenant),
    'engage',
      (SELECT count(*) FROM engage_campaigns   WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM engage_tiers       WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM engage_sessions    WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM engage_codes       WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM engage_redemptions WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM engage_contacts    WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM engage_scans       WHERE tenant_id = p_tenant)
  )
$function$;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION tenant_data_counts(p_tenant uuid)
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT jsonb_build_object(
    'logs',
      (SELECT count(*) FROM audit_log    WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM audit_events WHERE tenant_id = p_tenant),
    'transactions',
      (SELECT count(*) FROM orders               WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM order_items          WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM order_item_modifiers WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM order_adjustments    WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM payments             WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM shifts               WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM cash_drops           WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM account_transfers    WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM house_tab_settlements WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM expenses             WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM expense_allocations  WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM owner_ledger         WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM owner_cash_entries   WHERE tenant_id = p_tenant),
    'menu',
      (SELECT count(*) FROM menu_items                    WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM menu_categories               WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM menu_modifier_groups          WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM menu_modifiers                WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM menu_item_modifier_groups     WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM menu_category_modifier_groups WHERE tenant_id = p_tenant),
    'tables',      (SELECT count(*) FROM service_tables WHERE tenant_id = p_tenant),
    'house_tabs',  (SELECT count(*) FROM house_tabs     WHERE tenant_id = p_tenant),
    'owners',      (SELECT count(*) FROM cafe_owners    WHERE tenant_id = p_tenant),
    'inventory',
      (SELECT count(*) FROM inventory_items          WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM pack_rules               WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM stock_movements          WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM menu_item_inventory_link WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM modifier_inventory_link  WHERE tenant_id = p_tenant),
    'staff',
      (SELECT count(*) FROM staff           WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM staff_documents WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM staff_pay       WHERE tenant_id = p_tenant),
    'engage',
      (SELECT count(*) FROM engage_campaigns   WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM engage_tiers       WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM engage_sessions    WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM engage_codes       WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM engage_redemptions WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM engage_contacts    WHERE tenant_id = p_tenant)
    + (SELECT count(*) FROM engage_scans       WHERE tenant_id = p_tenant)
  )
$function$;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION purge_tenant_data(p_tenant uuid, p_scopes text[])
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  total bigint := 0;
  n     bigint;
  s     text[] := p_scopes;
  drop_tenant boolean := 'everything' = ANY(p_scopes);
BEGIN
  IF drop_tenant THEN
    s := ARRAY['logs','transactions','menu','tables','house_tabs','owners','inventory','staff','engage'];
  END IF;

  -- Catalog scopes RESTRICT-reference transaction rows; force 'transactions'.
  IF ('menu' = ANY(s) OR 'tables' = ANY(s) OR 'house_tabs' = ANY(s) OR 'owners' = ANY(s))
     AND NOT ('transactions' = ANY(s)) THEN
    s := array_append(s, 'transactions');
  END IF;

  -- 'engage' needs NO forcing rule in either direction, and that is by design
  -- rather than by luck. The lesson of 0064 was that a RESTRICT reference from a
  -- new table into an old one silently breaks purge for normal cafés, so this
  -- module's references outward were all chosen to be harmless:
  --   engage_redemptions -> orders            ON DELETE CASCADE
  --   engage_redemptions -> order_adjustments ON DELETE SET NULL
  --   engage_redemptions -> order_items       ON DELETE SET NULL
  --   engage_tiers/codes -> menu_items        ON DELETE SET NULL
  -- So purging 'transactions' or 'menu' without 'engage' cannot raise an FK
  -- error. Keeping the scopes independent also means purging transactions does
  -- not silently destroy the owner's campaign CONFIG, which forcing would.

  IF 'logs' = ANY(s) THEN
    DELETE FROM audit_events WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
    DELETE FROM audit_log    WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  END IF;

  -- Runs before 'transactions' so the redemption rows go explicitly rather than
  -- by cascade from orders — the row counts stay honest either way.
  -- Child-first within the module: contacts -> redemptions -> codes -> sessions
  -- -> scans -> tiers -> campaigns.
  IF 'engage' = ANY(s) THEN
    DELETE FROM engage_contacts    WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
    DELETE FROM engage_redemptions WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
    DELETE FROM engage_codes       WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
    DELETE FROM engage_sessions    WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
    DELETE FROM engage_scans       WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
    DELETE FROM engage_tiers       WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
    DELETE FROM engage_campaigns   WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  END IF;

  IF 'transactions' = ANY(s) THEN
    DELETE FROM owner_cash_entries WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
    DELETE FROM owner_ledger WHERE tenant_id = p_tenant AND (is_correction OR parent_loan_id IS NOT NULL); GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
    DELETE FROM owner_ledger WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
    DELETE FROM house_tab_settlements WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
    DELETE FROM orders WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n; -- cascades order_items (-> order_item_modifiers), order_adjustments, payments
    DELETE FROM staff_pay WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n; -- references expenses
    DELETE FROM account_transfers WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
    DELETE FROM cash_drops WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n; -- references expenses
    DELETE FROM expenses WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n; -- cascades expense_allocations
    DELETE FROM shifts WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  END IF;

  IF 'menu' = ANY(s) THEN
    DELETE FROM menu_items WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n; -- cascades menu_item_inventory_link, menu_item_modifier_groups
    DELETE FROM menu_categories WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n; -- cascades menu_category_modifier_groups
    DELETE FROM menu_modifier_groups WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n; -- cascades menu_modifiers -> modifier_inventory_link
  END IF;

  IF 'tables' = ANY(s) THEN
    DELETE FROM service_tables WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  END IF;

  IF 'house_tabs' = ANY(s) THEN
    DELETE FROM house_tabs WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  END IF;

  IF 'owners' = ANY(s) THEN
    DELETE FROM cafe_owners WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  END IF;

  IF 'inventory' = ANY(s) THEN
    DELETE FROM modifier_inventory_link WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
    DELETE FROM menu_item_inventory_link WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
    DELETE FROM inventory_items WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n; -- cascades pack_rules, stock_movements
  END IF;

  IF 'staff' = ANY(s) THEN
    DELETE FROM staff WHERE tenant_id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n; -- cascades staff_documents, staff_pay
  END IF;

  IF drop_tenant THEN
    DELETE FROM tenants WHERE id = p_tenant; GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  END IF;

  RETURN total;
END;
$function$;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION clone_tables()
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT ARRAY[
    'outlets',
    'menu_categories',
    'menu_items',
    'menu_modifier_groups',
    'menu_modifiers',
    'menu_item_modifier_groups',
    'menu_category_modifier_groups',
    'inventory_items',
    'pack_rules',
    'menu_item_inventory_link',
    'modifier_inventory_link',
    'service_tables',
    'house_tabs',
    'cafe_owners',
    'expense_categories',
    'staff',
    'staff_documents',
    'roles',
    'role_permissions',
    'tenant_members',
    'tenant_member_roles',
    'shifts',
    'orders',
    'order_items',
    'order_item_modifiers',
    'order_adjustments',
    'expenses',
    'expense_allocations',
    'payments',
    'house_tab_settlements',
    'stock_movements',
    'cash_drops',
    'account_transfers',
    'owner_ledger',
    'owner_cash_entries',
    'staff_pay',
    -- Engage CONFIG only. engage_tiers.menu_item_id remaps through
    -- _clonemap_menu_items because menu_items is already in this list.
    'engage_campaigns',
    'engage_tiers'
  ]
$function$;
-- +goose StatementEnd
-- +goose StatementBegin
DELETE FROM role_permissions rp USING roles r
WHERE rp.role_id = r.id AND r.is_system
  AND ((r.key = 'manager' AND rp.permission = 'stay:*') OR (r.key = 'waiter' AND rp.permission = 'stay:read'));
DROP INDEX IF EXISTS menu_items_system_key_uniq;
ALTER TABLE menu_items DROP COLUMN IF EXISTS system_key;
ALTER TABLE orders DROP COLUMN IF EXISTS stay_id;
DROP TABLE IF EXISTS stays;
DROP TABLE IF EXISTS stay_rooms;
-- +goose StatementEnd
