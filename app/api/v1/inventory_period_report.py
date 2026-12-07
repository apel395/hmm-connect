from app.services.stock_movement_value import sql_movement_value, sql_signed_movement_value
from datetime import date
from decimal import Decimal
from math import ceil
from typing import Literal
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import and_, case, func, or_, select, union
from app.core.database import get_db
from app.dependencies.auth import get_current_user
from app.models.chart_of_account import ChartOfAccount
from app.models.inventory import Inventory
from app.models.product import Product
from app.models.warehouse import Warehouse
from app.models.location import Location
from app.models.stock_movement import StockMovement
from app.models.goods_receipt import GoodsReceipt
from app.services.location_access import apply_warehouse_scope
from app.services.organization_access import resolve_organization_access
from app.api.v1.inventory import _effective_movement_date

router = APIRouter(prefix='/inventory/period-report', tags=['Inventory Reports'])


def _inventory_category(account_number: str | None, account_name: str | None) -> str:
    code = (account_number or "").strip()
    name = (account_name or "").lower()
    if code.startswith("100-300-100") or "food" in name or "makanan" in name:
        return "Makanan"
    if code.startswith("100-300-500") or "beverage" in name or "minuman" in name:
        return "Minuman"
    return "Lainnya"


CATEGORY_ORDER = ["Makanan", "Minuman", "Lainnya"]


def _grouped_summary(query, metrics):
    unit = func.coalesce(func.nullif(func.trim(Product.uom), ''), 'Unknown UOM')
    rows = query.with_entities(
        ChartOfAccount.id, ChartOfAccount.account_number, ChartOfAccount.account_name, unit,
        func.count(), *(func.coalesce(func.sum(value), 0) for value in metrics.values()),
    ).group_by(ChartOfAccount.id, ChartOfAccount.account_number, ChartOfAccount.account_name, unit).all()

    def totals():
        return dict.fromkeys(metrics, Decimal(0))

    def add(target, values):
        for key, value in zip(metrics, values):
            target[key] += Decimal(value)

    accounts = {}
    by_uom = {}
    grand = totals()
    total_items = 0
    for account_id, code, name, uom, count, *values in rows:
        if account_id not in accounts:
            accounts[account_id] = {
                'account_id': account_id, 'account_code': code, 'account_name': name,
                'stock_lines': 0, 'totals': totals(), 'by_uom': [],
            }
        account = accounts[account_id]
        account['stock_lines'] += count
        account['by_uom'].append({'uom': uom, 'totals': dict(zip(metrics, values))})
        add(account['totals'], values)
        add(by_uom.setdefault(uom, totals()), values)
        add(grand, values)
        total_items += count
    return {
        'total_items': total_items,
        'accounts': sorted(accounts.values(), key=lambda row: (row['account_code'] is None, row['account_code'] or '')),
        'totals': grand,
        'by_uom': [{'uom': uom, 'totals': values} for uom, values in by_uom.items()],
    }


@router.get('')
def period_report(date_from: date, date_to: date, warehouse_id: int | None = None,
                  business_unit_id: int | None = None, location_id: int | None = None,
                  search: str | None = None, page: int = Query(1, ge=1),
                  page_size: int = Query(50, ge=1, le=100), db=Depends(get_db), user=Depends(get_current_user),
                  account_id: int | None = None, view: Literal["report", "summary", "account"] = "report"):
    if date_from > date_to:
        raise HTTPException(422, 'From date must not exceed To date')
    scope = resolve_organization_access(db, user, location_id=location_id, business_unit_id=business_unit_id)
    keys = union(select(Inventory.product_id, Inventory.warehouse_id),
                 select(StockMovement.product_id, StockMovement.warehouse_id)).subquery()
    event_date = _effective_movement_date()
    incoming = case((StockMovement.movement_type == 'IN', func.abs(StockMovement.quantity)), else_=0)
    outgoing = case((StockMovement.movement_type == 'OUT', func.abs(StockMovement.quantity)), else_=0)
    signed = incoming - outgoing
    event_value = sql_signed_movement_value()
    incoming_value = case((StockMovement.movement_type == "IN", sql_movement_value()), else_=0)
    outgoing_value = case((StockMovement.movement_type == "OUT", sql_movement_value()), else_=0)
    within = and_(event_date >= date_from, event_date <= date_to)
    later = event_date > date_to
    source = StockMovement.reference_type
    expressions = {
        'in_quantity': func.sum(case((within, incoming), else_=0)),
        'out_quantity': func.sum(case((within, outgoing), else_=0)),
        'in_value': func.sum(case((within, incoming_value), else_=0)),
        'out_value': func.sum(case((within, outgoing_value), else_=0)),
        'later_quantity': func.sum(case((later, signed), else_=0)),
        'later_value': func.sum(case((later, event_value), else_=0)),
    }
    groups = {
        'receiving': source == 'GOODS_RECEIPT',
        'operational': source == 'STORE_REQUEST',
        'return': source.in_(['GOODS_RECEIPT_RETURN', 'SUPPLIER_RETURN', 'SUPPLIER_RETURN_REVERSAL']),
        'replacement': source == 'SUPPLIER_REPLACEMENT',
        'adjustment': source.in_(['STOCK_ADJUSTMENT', 'STOCK_OPNAME']),
    }
    known = or_(*groups.values())
    groups['other'] = or_(~known, source.is_(None))
    for name, condition in groups.items():
        expressions[name + '_quantity'] = func.sum(case((and_(within, condition), signed), else_=0))
        expressions[name + '_value'] = func.sum(case((and_(within, condition), event_value), else_=0))
    expressions['first_movement_id'] = func.min(StockMovement.id)
    movements = db.query(StockMovement.product_id.label('product_id'), StockMovement.warehouse_id.label('warehouse_id'),
        *[value.label(name) for name, value in expressions.items()]).outerjoin(GoodsReceipt,
        GoodsReceipt.id == StockMovement.goods_receipt_id).group_by(StockMovement.product_id, StockMovement.warehouse_id).subquery()
    q = db.query(Product, Warehouse, Inventory, ChartOfAccount, *[func.coalesce(movements.c[name], 0).label(name) for name in expressions])
    q = q.select_from(keys).join(Product, Product.id == keys.c.product_id).join(Warehouse, Warehouse.id == keys.c.warehouse_id)
    q = q.outerjoin(Location, Location.id == Warehouse.location_id).outerjoin(ChartOfAccount, ChartOfAccount.id == Product.inventory_account_id).outerjoin(Inventory,
        and_(Inventory.product_id == keys.c.product_id, Inventory.warehouse_id == keys.c.warehouse_id)).outerjoin(movements,
        and_(movements.c.product_id == keys.c.product_id, movements.c.warehouse_id == keys.c.warehouse_id))
    q = apply_warehouse_scope(q, user)
    if scope['business_unit_id'] is not None:
        q = q.filter(Location.business_unit_id == scope['business_unit_id'])
    if scope['location_id'] is not None:
        q = q.filter(Warehouse.location_id == scope['location_id'])
    if warehouse_id:
        q = q.filter(Warehouse.id == warehouse_id)
    if account_id is not None:
        q = q.filter(Product.inventory_account_id == account_id)
    elif view == 'account':
        q = q.filter(ChartOfAccount.id.is_(None))
    if search and search.strip():
        q = q.filter(or_(Product.code.ilike(f'%{search.strip()}%'), Product.name.ilike(f'%{search.strip()}%')))
    closing_qty = func.coalesce(Inventory.quantity, 0) - func.coalesce(movements.c.later_quantity, 0)
    closing_value = func.coalesce(Inventory.quantity, 0) * func.coalesce(Inventory.average_cost, 0) - func.coalesce(movements.c.later_value, 0)
    opening_qty = closing_qty - func.coalesce(movements.c.in_quantity, 0) + func.coalesce(movements.c.out_quantity, 0)
    opening_value = closing_value - func.coalesce(movements.c.in_value, 0) + func.coalesce(movements.c.out_value, 0)
    q = q.filter(or_(opening_qty != 0, closing_qty != 0, func.coalesce(movements.c.in_quantity, 0) != 0,
                     func.coalesce(movements.c.out_quantity, 0) != 0, opening_value != 0, closing_value != 0))
    if view == 'summary':
        metrics = {
            'opening_quantity': opening_qty, 'closing_quantity': closing_qty,
            'opening_value': opening_value, 'closing_value': closing_value,
            **{f'{name}_{metric}': movements.c[f'{name}_{metric}']
               for name in groups for metric in ('quantity', 'value')},
            'in_value': movements.c.in_value, 'out_value': movements.c.out_value,
        }
        return _grouped_summary(q, metrics)

    def _row_payload(product, warehouse, inventory, account, *values):
        stats = dict(zip(expressions, values))
        quantity = Decimal(inventory.quantity or 0) if inventory else Decimal('0')
        value = quantity * Decimal(inventory.average_cost or 0) if inventory else Decimal('0')
        closing = quantity - stats.pop('later_quantity')
        end_value = value - stats.pop('later_value')
        first_id = stats.pop('first_movement_id')
        category = _inventory_category(getattr(account, 'account_number', None), getattr(account, 'account_name', None))
        return {
            'id': inventory.id if inventory else -int(first_id),
            'product_id': product.id, 'product_code': product.code, 'product_name': product.name,
            'warehouse_id': warehouse.id, 'warehouse': warehouse.name, 'uom': product.uom,
            'inventory_category': category,
            'inventory_account_code': getattr(account, 'account_number', None),
            'inventory_account_name': getattr(account, 'account_name', None),
            **stats,
            'opening_quantity': closing - stats['in_quantity'] + stats['out_quantity'],
            'closing_quantity': closing,
            'opening_value': end_value - stats['in_value'] + stats['out_value'],
            'closing_value': end_value,
            'missing_inventory_snapshot': inventory is None,
        }

    total = q.count()
    page_query = q.order_by(Warehouse.code, Product.code, Product.id, Warehouse.id)
    rows = [_row_payload(*result) for result in page_query.offset((page - 1) * page_size).limit(page_size)]
    pagination = {'items': rows, 'total_items': total, 'total_pages': ceil(total / page_size)}
    if view == 'account':
        return pagination

    summary = q.with_entities(func.coalesce(func.sum(opening_value), 0),
        func.coalesce(func.sum(movements.c.in_value), 0), func.coalesce(func.sum(movements.c.out_value), 0),
        func.coalesce(func.sum(closing_value), 0)).one()
    # Never sum quantities across KG, PCS, LTR, etc.
    by_uom = q.with_entities(Product.uom, func.sum(opening_qty), func.sum(movements.c.in_quantity),
        func.sum(movements.c.out_quantity), func.sum(closing_qty)).group_by(Product.uom).all()

    account_rows = q.with_entities(
        ChartOfAccount.id.label('account_id'),
        ChartOfAccount.account_number.label('account_number'),
        ChartOfAccount.account_name.label('account_name'),
        func.count().label('stock_lines'),
        func.coalesce(func.sum(opening_value), 0).label('opening_value'),
        func.coalesce(func.sum(movements.c.in_value), 0).label('in_value'),
        func.coalesce(func.sum(movements.c.out_value), 0).label('out_value'),
        func.coalesce(func.sum(closing_value), 0).label('closing_value'),
    ).group_by(ChartOfAccount.id, ChartOfAccount.account_number, ChartOfAccount.account_name).all()
    totals_by_account = []
    for account_id, account_number, account_name, stock_lines, opening, incoming, outgoing, closing in account_rows:
        totals_by_account.append({
            'account_id': account_id,
            'account_code': account_number,
            'account_name': account_name,
            'inventory_category': _inventory_category(account_number, account_name),
            'stock_lines': int(stock_lines or 0),
            'opening_value': Decimal(opening or 0),
            'in_value': Decimal(incoming or 0),
            'out_value': Decimal(outgoing or 0),
            'closing_value': Decimal(closing or 0),
        })
    totals_by_account.sort(key=lambda row: row['account_code'] or '')

    category_totals = {name: {
        'category': name, 'opening_value': Decimal('0'), 'in_value': Decimal('0'),
        'out_value': Decimal('0'), 'closing_value': Decimal('0'), 'stock_lines': 0,
    } for name in CATEGORY_ORDER}
    for account in totals_by_account:
        bucket = category_totals[account['inventory_category']]
        bucket['stock_lines'] += account['stock_lines']
        for key in ('opening_value', 'in_value', 'out_value', 'closing_value'):
            bucket[key] += account[key]

    return {
        **pagination,
        'summary': dict(zip(('opening_value', 'in_value', 'out_value', 'closing_value'), summary)),
        'quantity_totals_by_uom': [{'uom': uom, 'opening': opening or 0, 'in_quantity': inc or 0,
                                  'out_quantity': out or 0, 'closing': closing or 0} for uom, opening, inc, out, closing in by_uom],
        'totals_by_category': [category_totals[name] for name in CATEGORY_ORDER],
        'totals_by_account': totals_by_account,
        'basis': 'CURRENT_SNAPSHOT_ROLLED_BACK_BY_RECORDED_MOVEMENTS',
    }
