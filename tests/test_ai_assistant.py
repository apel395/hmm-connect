from datetime import datetime, timezone

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.core.config import settings
from app.core.database import get_db
from app.core.security import create_access_token
from app.main import app
from app.models import Base
from app.models.user import User


@pytest.fixture
def client_setup(monkeypatch):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        for name in ("pilot", "other"):
            db.add(User(
                username=name, full_name=name, email=f"{name}@example.com",
                password_hash="unused", is_active=True, active_session_id="test",
                session_last_activity_at=datetime.now(timezone.utc),
            ))
        db.commit()

    def database():
        with Session(engine) as db:
            yield db

    monkeypatch.setitem(app.dependency_overrides, get_db, database)
    monkeypatch.setattr(settings, "AI_ASSISTANT_ENABLED", True)

    def headers(name):
        return {"Authorization": f"Bearer {create_access_token(name, 'test')}"}

    with TestClient(app) as client:
        yield client, headers, engine

    engine.dispose()


def test_assistant_is_available_to_every_signed_in_account(client_setup, monkeypatch):
    client, headers, _ = client_setup
    question = {"question": "Bagaimana cara menerima barang dari PO?"}
    assert client.get("/api/v1/assistant/status").status_code == 401
    assert client.post("/api/v1/assistant/chat", json=question).status_code == 401
    for name in ("pilot", "other"):
        auth = headers(name)
        assert client.get("/api/v1/assistant/status", headers=auth).json() == {"enabled": True}
        response = client.post("/api/v1/assistant/chat", headers=auth, json=question)
        assert response.status_code == 200
        assert "Purchasing → Receiving" in response.json()["answer"]

    monkeypatch.setattr(settings, "AI_ASSISTANT_ENABLED", False)
    assert client.get("/api/v1/assistant/status", headers=headers("pilot")).json() == {"enabled": False}
    assert client.post("/api/v1/assistant/chat", headers=headers("pilot"), json=question).status_code == 403


@pytest.mark.parametrize(("question", "expected"), [
    ("Di mana saya cek invoice supplier dan pembayaran?", "Finance → Accounts Payable"),
    ("Bagaimana cara mencari transaksi di General Ledger?", "Finance → Journal → General Ledger"),
    ("Save Progress saat upload foto Receiving?", "Save Progress"),
    ("Cara cek hasil stock opname", "Inventory → Stock Opname"),
    ("Receiving dan Inventory", "Topik mana"),
    ("What is the weather?", "Saya bisa membantu penggunaan HMM Connect"),
    ("How do I book an airport shuttle?", "Saya bisa membantu penggunaan HMM Connect"),
])
def test_assistant_matches_only_built_in_guidance(client_setup, question, expected):
    client, headers, _ = client_setup
    response = client.post(
        "/api/v1/assistant/chat", headers=headers("other"), json={"question": question},
    )
    assert response.status_code == 200
    assert expected in response.json()["answer"]


def test_assistant_uses_the_recent_topic_for_a_short_follow_up(client_setup):
    client, headers, _ = client_setup
    response = client.post(
        "/api/v1/assistant/chat",
        headers=headers("pilot"),
        json={
            "question": "Lalu?",
            "history": [{"question": "Receiving dari PO", "answer": "A client-supplied answer"}],
        },
    )
    assert response.status_code == 200
    assert "Purchasing → Receiving" in response.json()["answer"]
    assert "A client-supplied answer" not in response.json()["answer"]
