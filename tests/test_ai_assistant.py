from datetime import datetime, timezone

import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.api.v1 import assistant
from app.core.config import settings
from app.core.database import get_db
from app.core.security import create_access_token
from app.main import app
from app.models import Base
from app.models.audit_log import AuditLog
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
    monkeypatch.setattr(settings, "AI_ASSISTANT_OPENAI_API_KEY", SecretStr("test-key"))

    def headers(name):
        return {"Authorization": f"Bearer {create_access_token(name, 'test')}"}

    with TestClient(app) as client:
        yield client, headers, engine

    engine.dispose()


def test_assistant_is_available_to_every_active_account(client_setup, monkeypatch):
    client, headers, _ = client_setup
    monkeypatch.setattr(assistant, "_request_answer", lambda *_: assistant.ChatReply(answer="Buka Receiving."))
    assert client.get("/api/v1/assistant/status").status_code == 401
    assert client.post("/api/v1/assistant/chat", json={"question": "Receiving?"}).status_code == 401
    assert client.get("/api/v1/assistant/status", headers=headers("other")).json() == {"enabled": True}
    assert client.post(
        "/api/v1/assistant/chat", headers=headers("other"), json={"question": "Receiving?"},
    ).status_code == 200
    assert client.get("/api/v1/assistant/status", headers=headers("pilot")).json() == {"enabled": True}

    monkeypatch.setattr(settings, "AI_ASSISTANT_ENABLED", False)
    assert client.get("/api/v1/assistant/status", headers=headers("pilot")).json() == {"enabled": False}
    assert client.post(
        "/api/v1/assistant/chat", headers=headers("pilot"), json={"question": "Receiving?"},
    ).status_code == 403


def test_assistant_reserves_quota_and_sends_only_chat_context(client_setup, monkeypatch):
    client, headers, engine = client_setup
    requests = []

    def provider(url, *, json, **kwargs):
        assert url == "https://api.openai.com/v1/responses"
        requests.append(json)
        return httpx.Response(200, request=httpx.Request("POST", url), json={
            "status": "completed",
            "output": [
                {"type": "reasoning"},
                {"type": "message", "content": [{
                    "type": "output_text",
                    "text": '{"in_scope": true, "answer": "Buka menu Receiving."}',
                }]},
            ],
        })

    monkeypatch.setattr(assistant.httpx, "post", provider)
    chat_url = "/api/v1/assistant/chat"
    auth = headers("pilot")
    assert client.post(chat_url, headers=auth, json={"question": " "}).status_code == 422
    payload = {"question": " Langkah berikutnya? ", "history": [{"question": "Receiving?", "answer": "Pilih PO."}]}
    assert client.post(chat_url, headers=auth, json=payload).json() == {"answer": "Buka menu Receiving."}
    assert client.post(chat_url, headers=auth, json=payload).status_code == 429
    assert len(requests) == 1
    assert requests[0]["store"] is False
    assert requests[0]["text"]["format"]["strict"] is True
    assert requests[0]["input"] == [
        {"role": "user", "content": "Receiving?"},
        {"role": "assistant", "content": "Pilih PO."},
        {"role": "user", "content": "Langkah berikutnya?"},
    ]

    with Session(engine) as db:
        event = db.execute(select(AuditLog)).scalar_one()
        assert event.action == "ASSISTANT_REQUEST"
        assert event.details is None


def test_provider_error_does_not_expose_its_response(client_setup, monkeypatch):
    client, headers, _ = client_setup

    def provider(url, **kwargs):
        return httpx.Response(401, request=httpx.Request("POST", url), text="sensitive upstream details")

    monkeypatch.setattr(assistant.httpx, "post", provider)
    response = client.post(
        "/api/v1/assistant/chat", headers=headers("pilot"), json={"question": "Receiving?"},
    )
    assert response.status_code == 502
    assert response.json() == {"detail": "Assistant service unavailable"}


@pytest.mark.parametrize(("assistant_key", "expected_key"), [
    (None, "photo-key"),
    (SecretStr("  "), "photo-key"),
    (SecretStr("assistant-key"), "assistant-key"),
])
def test_assistant_reuses_lambda_photo_key(client_setup, monkeypatch, assistant_key, expected_key):
    client, headers, _ = client_setup
    monkeypatch.setattr(settings, "AI_ASSISTANT_OPENAI_API_KEY", assistant_key)
    monkeypatch.setattr(settings, "RECEIVING_PHOTO_OPENAI_API_KEY", "photo-key")

    def provider(chat, api_key):
        assert api_key == expected_key
        return assistant.ChatReply(answer="Buka Receiving.")

    monkeypatch.setattr(assistant, "_request_answer", provider)
    assert client.get("/api/v1/assistant/status", headers=headers("other")).json() == {"enabled": True}
    auth = headers("pilot")
    assert client.get("/api/v1/assistant/status", headers=auth).json() == {"enabled": True}
    assert client.post("/api/v1/assistant/chat", headers=auth, json={"question": "Receiving?"}).status_code == 200


@pytest.mark.parametrize(("output", "expected_status", "expected_body"), [
    (
        '{"in_scope": false, "answer": "Unrelated material should not appear."}',
        200,
        {"answer": assistant.SCOPE_REPLY},
    ),
    (
        'Unstructured text should not appear.',
        502,
        {"detail": "Assistant service unavailable"},
    ),
])
def test_assistant_filters_off_topic_or_unstructured_provider_output(
    client_setup, monkeypatch, output, expected_status, expected_body,
):
    client, headers, _ = client_setup

    def provider(url, **kwargs):
        return httpx.Response(200, request=httpx.Request("POST", url), json={
            "status": "completed",
            "output": [
                {"type": "message", "content": [{"type": "output_text", "text": output}]},
            ],
        })

    monkeypatch.setattr(assistant.httpx, "post", provider)
    response = client.post(
        "/api/v1/assistant/chat", headers=headers("other"), json={"question": "What is the weather?"},
    )
    assert response.status_code == expected_status
    assert response.json() == expected_body
