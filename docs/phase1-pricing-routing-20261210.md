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

## Item category accounting rules (follow-up, 2026-12-12)

Category is now the system source for accounting defaults. Finance owns one
rule per Item Master group, optionally split per subgroup:

- default inventory treatment (stock, direct use, fixed asset, non-stock,
  per receipt or review required),
- expense / consumption account,
- inventory asset account,
- fixed asset account.

The rule is stored in `item_category_account_rules` and seeded from the
categories and accounts already used in production (Food, Beverage, Material,
Asset). A subgroup rule overrides its group rule. Explicit Item Master values
always win. Resolution order for a Warehouse line is: item
`inventory_account_id` → category inventory account → expense-account pair →
location mapping → global `INVENTORY_<ROLE>_ACCOUNT` → error. If an item
deliberately uses a different expense account from its category, that item's
own expense account is the signal instead of the category asset, so an item
classified as Beverage but expensed as Makanan still posts to Inv Makanan.
Direct-use lines resolve the item expense account, then the category expense
account.

New items inherit the category treatment and missing accounts on save; existing
items are not rewritten. Finance and Admin manage the rules in **Finance Setup →
Item Categories**, which also shows a setup-health summary (categories without
mappings, items missing expense/inventory, items still in review, and locations
without an inventory mapping).

The same screen has a **Fill missing Item Master mappings** tool. It previews the
items and accounts, then copies category defaults onto items that have an empty
expense, inventory or fixed-asset field. It never overwrites an explicit mapping
or changes a treatment, records the number of items changed in the audit log, and
is idempotent. Items whose expense account conflicts with the category keep their
own expense classification and receive the inventory account paired with that
expense instead.

Revision `20261212_item_category_accounts` creates the table and seeds the 21
existing group/subgroup rules. It is additive and creates no product, receipt,
stock or journal change. Apply it before deploying the backend code that reads
the table.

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

`products.quick_create` is inserted by the phase 1 migration and granted to
`PURCHASING`, `WAREHOUSE` and `STORE` by `20261213_quick_create_roles`. Those
are the three standard roles that already hold `receiving.create`. Administrators
can grant or revoke it on the Roles screen; `SYSTEM_ADMINISTRATOR` bypasses
permission checks. The in-receiving quick-create dialog now applies the item
category treatment and accounts, so the operator only confirms the item name,
category and unit.

`20261214_merge_duplicate_core_roles` unions the legacy space-named approval
roles (`GENERAL MANAGER`, `HO PURCHASING`, `PM/CAMP BOSS`) into the canonical
underscore roles and deletes the duplicate rows. Users, permission grants and any
workflow-step reference move to the canonical role first, so nobody loses access.
Approval matching already normalized the two spellings; the merge only makes the
Roles screen and the permission matrix unambiguous.

## Verification performed before release

- Migration upgraded and downgraded on a copy of the production schema.
- Backend suite: 1,139 passed, 21 skipped; 6 failures reproduced unchanged on
  the base commit (approval-chain fixtures unrelated to this release).
- Frontend typecheck, lint and production build passed.
- Receiving, item-master, purchasing-print and master-dropdown scripts passed.
- Production and demo databases migrated to `20261210_phase1_pricing_routing`;
  existing Market Lists remain unflagged.

## Post-release verification (2026-12-12)

- Category rules applied to `erp_db` and `erp_demo` (21 rules each).
- All 971 draft receipts (12,619 lines) resolve a receiving debit account with
  the production posting resolver: 3,948 warehouse lines and 8,671 direct-use
  lines, with zero COA gaps. This includes fixed-asset lines that use the fixed
  asset account rather than an expense account.
- A production item grouped as Beverage but expensed as Makanan still posts to
  Inv Makanan, and a category-only expense mapping resolves without an item
  account.
- Backend suite after the category work: 1,169 passed, 21 skipped; the same six
  pre-existing approval fixtures fail unchanged.
- Quick-create permission granted to PURCHASING, WAREHOUSE and STORE on both
  databases; the Roles screen has a read-only permission matrix that flags any
  permission granted to no role.
- Duplicate legacy approval roles merged into the canonical underscore roles on
  both databases; the migrated users keep every permission they had before.

## Rollback

Head is `20261214_merge_duplicate_core_roles`. That migration is additive for
users and permissions and only removes the empty duplicate role rows; its
downgrade is intentionally a no-op because role membership is live administrator
configuration. `alembic downgrade 20261213_quick_create_roles` removes the
quick-create grants, `20261212_item_category_accounts` removes the category
rules, and `20261211_inventory_coa_fallback` removes only the three global
inventory keys. `alembic downgrade 20261202_receiving_photo_import` additionally
removes the two columns, both indexes and the permission (the permission only
when it has not been assigned to a role). Application code can be redeployed
without these features; old documents keep their recorded destinations.
