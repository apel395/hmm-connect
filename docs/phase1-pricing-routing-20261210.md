# Phase 1 — per-receipt routing, location pricing and tax exceptions

Status: additive, opt-in release. Existing documents are not reinterpreted.

## What changed

- `PER_RECEIPT` inventory treatment. It has **no Item Master default**; every
  receiving line chooses `WAREHOUSE` or `DIRECT_USE`. Both an Inventory Asset and
  an Expense COA are required, but no override reason is needed because there is
  no default to deviate from.
- `REVIEW_REQUIRED` (and a blank or unknown legacy treatment) no longer stops a
  receipt. The line must still choose Warehouse or Direct Use, but that choice is
  enough to post and the Item Master keeps its review flag for cleanup.
- Item COA mappings are no longer erased on an unrelated edit or a treatment
  change. Production already has STOCK items with both inventory and expense
  mappings; those records now stay intact.
- Receiving price history is scoped to the document location, with a fallback
  order of location receipt → wider posted-receipt history → Item Master.
  Suggestions are advisory and never overwrite a price the user already entered.
- `POST /products/quick-create` creates a restricted BUY item. It never sets a
  tax profile, selling price, reference-cost policy or opening stock. New items
  remain `REVIEW_REQUIRED` unless the caller explicitly applies a category
  suggestion.
- Market List tax review is a warning and a Finance exception queue, not a hard
  `409`. The document continues through approval; the AP invoice remains the
  final VAT authority. `GET /market-lists/tax-exceptions` lists the queue.

## Inventory COA fallback (follow-up, 2026-12-11)

Receiving a stock line at a location without `LOCATION_<id>_INVENTORY_*`
settings failed with "requires an Inventory Asset COA in Item Master", even
when the item category was known (for example Rumin/Beverage).

The direct expense account is now the system's category signal: the account
pair is matched by category name (`Beban Pokok Makanan` → `Inv Makanan`,
`Beban Pokok Minuman` → `Inv Minuman`, and so on). `inventory_account` resolves
in this order: item `inventory_account_id` → expense-account category pair →
location inventory mapping → global `INVENTORY_<ROLE>_ACCOUNT` → error. An
explicit Item Master mapping always wins, and the item name never overrides the
posted expense category.

Saving a STOCK or PER_RECEIPT item fills a missing `inventory_account_id` from
its expense account. Existing rows are not rewritten; the pair is applied when
the receipt posts.

Revision `20261211_inventory_coa_fallback` seeds the three global mappings from
the existing location settings (Beverage, Food, Material). It is a plain data
insert and does not touch receipts, stock, journals or products. Apply it before
the backend code that reads those keys.

## Migration

Revision: `20261210_phase1_pricing_routing` (down revision
`20261202_receiving_photo_import`).

Additive only: two `market_lists` columns (`tax_review_flagged`,
`tax_review_note`), two indexes, and the `products.quick_create` permission. No
historical receipt, inventory, journal, product or invoice row is rewritten.

Apply it from an isolated EC2 worktree of the released backend commit **before**
the Lambda code that reads the new columns:

```bash
git -C /opt/hmm-connect worktree add --detach /tmp/phase1-migrate <backend-sha>
ln -s /opt/hmm-connect/.env /tmp/phase1-migrate/.env
cd /tmp/phase1-migrate
/opt/hmm-connect/.venv/bin/alembic upgrade head
```

If `hmm_app` does not own schema `public`, grant schema `CREATE` for the duration
of the migration and revoke it afterwards. The demo database (`erp_demo`) uses
the same model and must be migrated too.

## Permission

`products.quick_create` is inserted by the migration but granted to no role by
default. Grant it through Administrator → Roles to the operational roles that
should create restricted items while receiving. `SYSTEM_ADMINISTRATOR` already
bypasses permission checks.

## Verification performed before release

- Migration upgraded and downgraded on a copy of the production schema.
- Backend suite: 1,139 passed, 21 skipped; 6 failures reproduced unchanged on
  the base commit (approval-chain fixtures unrelated to this release).
- Frontend typecheck, lint and production build passed.
- Receiving, item-master, purchasing-print and master-dropdown scripts passed.
- Production and demo databases migrated to `20261210_phase1_pricing_routing`;
  existing Market Lists remain unflagged.

## Rollback

Head is `20261211_inventory_coa_fallback`, so `alembic downgrade -1` removes only
the three global inventory keys. `alembic downgrade 20261202_receiving_photo_import`
additionally removes the two columns, both indexes and the permission (the
permission only when it has not been assigned to a role). Application code can be
redeployed without these features; old documents keep their recorded destinations.
