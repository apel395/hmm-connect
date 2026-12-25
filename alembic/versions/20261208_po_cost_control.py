"""Route the second purchase order approval stage to Cost Control."""

from alembic import op


revision = "20261208_po_cost_control"
down_revision = "20261202_receiving_photo_import"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        INSERT INTO roles (name, description)
        SELECT 'COST CONTROL', 'Reviews purchase orders at the Cost Control stage'
        WHERE NOT EXISTS (
            SELECT 1 FROM roles
            WHERE replace(replace(upper(trim(name)), '_', ' '), '-', ' ') = 'COST CONTROL'
        )
        ON CONFLICT (name) DO NOTHING
    """)
    op.execute("""
        INSERT INTO permissions (code, description)
        VALUES ('po.view', 'View purchase orders'), ('po.approve', 'Approve or reject purchase orders')
        ON CONFLICT (code) DO NOTHING
    """)
    cost_control = """
        SELECT id, name FROM roles
        WHERE replace(replace(upper(trim(name)), '_', ' '), '-', ' ') = 'COST CONTROL'
        ORDER BY id LIMIT 1
    """
    op.execute(f"""
        INSERT INTO role_permissions (role_id, permission_id)
        SELECT cost_control.id, permissions.id
        FROM ({cost_control}) AS cost_control CROSS JOIN permissions
        WHERE permissions.code IN ('po.view', 'po.approve')
        ON CONFLICT DO NOTHING
    """)
    op.execute(f"""
        UPDATE approval_workflow_steps
        SET name = 'Cost Control Approval',
            approver_role_id = (SELECT id FROM ({cost_control}) AS role),
            updated_at = CURRENT_TIMESTAMP
        WHERE step_order = 2
          AND workflow_id IN (SELECT id FROM approval_workflows WHERE code = 'PO_APPROVAL')
          AND approver_role_id IN (SELECT id FROM roles WHERE upper(trim(name)) = 'FINANCE')
    """)
    op.execute(f"""
        UPDATE approval_request_steps
        SET name = 'Cost Control Approval',
            approver_role_name = (SELECT name FROM ({cost_control}) AS role)
        WHERE step_order = 2
          AND upper(trim(approver_role_name)) = 'FINANCE'
          AND status IN ('WAITING', 'PENDING')
          AND approval_request_id IN (
              SELECT request.id FROM approval_requests AS request
              JOIN approval_workflows AS workflow ON workflow.id = request.workflow_id
              WHERE request.entity_type = 'PURCHASE_ORDER'
                AND request.status = 'PENDING'
                AND workflow.code = 'PO_APPROVAL'
          )
    """)


def downgrade() -> None:
    # Preserve live role grants and approval snapshots, including subsequent decisions.
    pass
