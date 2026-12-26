"""The help chat: short answers about Encore, and feedback for the person running it."""

from __future__ import annotations

import logging
import os
from typing import Any, Literal

import httpx
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from backend.account_data import AccountData
from backend.encore_operations import is_moderator
from backend.supabase_rest import get_read_client, get_rest_client

router = APIRouter(prefix="/v1/help", tags=["help"])
logger = logging.getLogger(__name__)

MODEL = "gemini-3.5-flash-lite"
ENDPOINT = f"https://generativelanguage.googleapis.com/v1beta/models/{MODEL}:generateContent"
QUESTIONS_PER_DAY = 30
FEEDBACK_PER_DAY = 10

SYSTEM = """You are the help assistant inside Encore, a small invite-only concert and album \
journal. Answer in a few short sentences of plain text, without Markdown.

About Encore:
- Stage is the default concert view and Classic is another view of the same library, linked in \
the footer, which also switches between dark mode and daylight.
- "Add concert" records upcoming, attended or cancelled shows with date, venue, price, seat, \
notes and ratings. In Albums, "Find album" adds a record to review.
- A concert rating weighs enjoyment at 50 percent, and stage, setlist and seat at one sixth \
each. Missing parts are left out and the rest re-weighted. A manual override needs a reason.
- Stats and Live Recap summarize your history. Friends lets you choose a handle, send requests, \
and share a plan or review. Accepted friends see the artist, venue and date of shows a member \
went to, plus their concert ratings and review notes, including older ones. Both are on by \
default and can be switched off under Profile preferences with "Show my concerts to friends" and \
"Show my reviews to friends". Price, seat, event notes and companions are not shown to friends. \
Other posts are shared only when the member chooses, and can be withdrawn.
- Profile settings let you download your account data or request account closure. Details are \
at /privacy.html.
- The app keeps working offline for some changes and syncs them later.

You cannot see or change the person's library, so never claim to. If you are not sure something \
exists in Encore, say so rather than guessing. You may answer general music and concert \
questions, without current tour dates or ticket prices because you cannot look them up. For a \
bug, a missing feature or an account problem, suggest the Feedback tab of this chat."""


class Turn(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=4000)


class Question(BaseModel):
    messages: list[Turn] = Field(min_length=1, max_length=11)


class Feedback(BaseModel):
    kind: Literal["idea", "problem", "other"]
    message: str = Field(min_length=1, max_length=1000)
    page: str = Field(default="", max_length=120)


def account(rest=Depends(get_rest_client, scope="function")) -> AccountData:
    if not isinstance(rest, AccountData):
        raise HTTPException(404, "Help is available with an Encore account")
    return rest


def api_key() -> str:
    return os.getenv("GEMINI_API_KEY", "").strip()


@router.get("")
def status(rest: AccountData = Depends(account)):
    return {"ai": bool(api_key()), "inbox": is_moderator(rest.member.user_id)}


def reserve_question(rest: AccountData) -> None:
    with rest._connection() as connection:
        allowed = connection.execute(
            """
            insert into public.encore_help_usage as used (member_id, day, requests)
            values (%s, current_date, 1)
            on conflict (member_id) do update
            set day = current_date,
                requests = case when used.day = current_date then used.requests + 1 else 1 end
            where used.day <> current_date or used.requests < %s
            returning 1
            """,
            (rest.member.user_id, QUESTIONS_PER_DAY),
        ).fetchone()
    if not allowed:
        raise HTTPException(429, "That is all the questions for today. Try again tomorrow.")


def answer(messages: list[dict]) -> str:
    response = httpx.post(
        ENDPOINT,
        headers={"x-goog-api-key": api_key()},
        json={
            "systemInstruction": {"parts": [{"text": SYSTEM}]},
            "contents": [
                {
                    "role": "model" if turn["role"] == "assistant" else "user",
                    "parts": [{"text": turn["content"]}],
                }
                for turn in messages
            ],
            # The limit includes the model's thinking, so it is well above a short answer.
            "generationConfig": {
                "maxOutputTokens": 2000,
                "thinkingConfig": {"thinkingLevel": "low"},
            },
        },
        timeout=40.0,
    )
    response.raise_for_status()
    body = response.json()
    candidate = (body.get("candidates") or [{}])[0]
    blocked = body.get("promptFeedback", {}).get("blockReason")
    if blocked or candidate.get("finishReason") in {"SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST"}:
        return "I can't help with that one."
    parts = candidate.get("content", {}).get("parts", [])
    text = "".join(part.get("text", "") for part in parts if not part.get("thought")).strip()
    return text or "I don't have an answer for that."


def waiting_account(rest: Any = Depends(get_read_client)) -> AccountData:
    """The count is saved at once, so it survives a failure and holds nothing while we wait."""
    return account(rest)


@router.post("/ask")
def ask(payload: Question, rest: AccountData = Depends(waiting_account)):
    if not api_key():
        raise HTTPException(503, "The assistant is not switched on yet")
    turns = [turn.model_dump() for turn in payload.messages]
    if turns[0]["role"] != "user" or turns[-1]["role"] != "user":
        raise HTTPException(422, "A conversation starts and ends with a question")
    if len(turns[-1]["content"]) > 500:
        raise HTTPException(422, "Keep questions under 500 characters")
    reserve_question(rest)
    try:
        return {"answer": answer(turns)}
    except Exception as exc:
        busy = isinstance(exc, httpx.HTTPStatusError) and exc.response.status_code == 429
        # The provider's message can quote the request, so only its type is logged.
        logger.warning("help assistant failed: %s", type(exc).__name__)
        if busy:
            raise HTTPException(429, "The assistant is busy. Try again later.") from None
        raise HTTPException(502, "The assistant could not answer. Try again shortly.") from None


@router.post("/feedback")
def send_feedback(payload: Feedback, rest: AccountData = Depends(account)):
    message = payload.message.strip()
    if not message:
        raise HTTPException(422, "Write a message first")
    with rest._connection() as connection:
        # Serialize one member's submissions so the daily allowance holds.
        connection.execute(
            "select 1 from public.app_members where user_id = %s for update",
            (rest.member.user_id,),
        )
        written = connection.execute(
            """
            insert into public.encore_feedback (member_id, kind, message, page)
            select %(member)s, %(kind)s, %(message)s, %(page)s
            where (
                select count(*) from public.encore_feedback
                where member_id = %(member)s and created_at > now() - interval '1 day'
            ) < %(limit)s
            returning id
            """,
            {
                "member": rest.member.user_id,
                "kind": payload.kind,
                "message": message,
                "page": payload.page,
                "limit": FEEDBACK_PER_DAY,
            },
        ).fetchone()
    if not written:
        raise HTTPException(429, "Thanks. That is the limit for today.")
    return {"sent": True}


@router.get("/feedback")
def inbox(rest: AccountData = Depends(account)):
    if not is_moderator(rest.member.user_id):
        raise HTTPException(403, "Only the person running Encore can read feedback")
    with rest._connection() as connection:
        return connection.execute(
            """
            select f.id, f.kind, f.message, f.page, f.created_at, m.display_name
            from public.encore_feedback f
            join public.app_members m on m.user_id = f.member_id
            order by f.created_at desc limit 50
            """
        ).fetchall()
