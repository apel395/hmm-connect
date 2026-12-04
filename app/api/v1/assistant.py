from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, StringConstraints

from app.core.config import settings
from app.dependencies.auth import get_current_user
from app.models.user import User
from app.services.assistant_guide import answer_question

router = APIRouter(prefix="/assistant", tags=["Assistant"])

Question = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1500)]
Answer = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4500)]


class Turn(BaseModel):
    question: Question
    answer: Answer


class ChatRequest(BaseModel):
    question: Question
    history: list[Turn] = Field(default_factory=list, max_length=6)


class ChatStatus(BaseModel):
    enabled: bool


class ChatReply(BaseModel):
    answer: Answer


@router.get("/status", response_model=ChatStatus)
def assistant_status(_user: User = Depends(get_current_user)) -> ChatStatus:
    return ChatStatus(enabled=settings.AI_ASSISTANT_ENABLED)


@router.post("/chat", response_model=ChatReply)
def chat(payload: ChatRequest, _user: User = Depends(get_current_user)) -> ChatReply:
    if not settings.AI_ASSISTANT_ENABLED:
        raise HTTPException(status_code=403, detail="AI assistant is disabled")
    previous_question = payload.history[-1].question if payload.history else None
    return ChatReply(answer=answer_question(payload.question, previous_question))
