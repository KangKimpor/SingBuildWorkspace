"""Vercel Python serverless function: read recent Telegram group messages for the site workspace.

POST /api/site-telegram
Headers: Authorization: Bearer <Supabase user access token>, Content-Type: application/json
Body:    {"from": "YYYY-MM-DD", "to": "YYYY-MM-DD"}   (inclusive local dates, Asia/Phnom_Penh)

Telethon is imported lazily inside the Telegram fetch so the pure helper functions can be
unit-tested without installing telethon.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import sys
import traceback
import urllib.error
import urllib.request
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone, tzinfo
from http.server import BaseHTTPRequestHandler
from typing import Any, Callable, Mapping
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

# ---------------------------------------------------------------------------
# Constants and timezone
# ---------------------------------------------------------------------------

DEFAULT_SUPABASE_URL = "https://nlcpjdokfvawlpzyfytx.supabase.co"
DEFAULT_SENDER = "Chin Sros"
DEFAULT_CHAT_TITLE = "越南大使馆"
MAX_RANGE_DAYS = 31
TELEGRAM_TIMEOUT_SECONDS = 25.0
MAX_BODY_BYTES = 16 * 1024
SUPABASE_VERIFY_TIMEOUT_SECONDS = 8.0
DIALOG_LIMIT = 300
MESSAGE_LIMIT = 400

SESSION_PROBLEM_MESSAGE = (
    "Telegram session was revoked — re-run scripts/site-telegram-session.py and update "
    "SITE_TELEGRAM_STRING_SESSION (use a dedicated session; do not use one session in two places)."
)


def _load_phnom_penh_tz() -> tzinfo:
    try:
        return ZoneInfo("Asia/Phnom_Penh")
    except (ZoneInfoNotFoundError, ValueError):
        # Cambodia is UTC+7 all year with no DST.
        return timezone(timedelta(hours=7), "UTC+07")


PHNOM_PENH_TZ: tzinfo = _load_phnom_penh_tz()

_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


# ---------------------------------------------------------------------------
# Error types
# ---------------------------------------------------------------------------


class BadRequestError(ValueError):
    """Invalid client input -> HTTP 400."""


class ConfigError(ValueError):
    """Missing or invalid server environment configuration -> HTTP 503."""


class AuthVerificationError(RuntimeError):
    """Supabase token verification endpoint unavailable -> HTTP 502."""


class TelegramServiceError(RuntimeError):
    """User-actionable Telegram failure with an explicit HTTP status."""

    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.message = message


# ---------------------------------------------------------------------------
# Error JSON helpers
# ---------------------------------------------------------------------------


def error_payload(message: str) -> dict[str, Any]:
    return {"ok": False, "error": message}


def success_payload(chat_title: str, messages: list[dict[str, Any]]) -> dict[str, Any]:
    return {"ok": True, "chat": chat_title, "messages": messages}


def env_error_message(missing: list[str]) -> str:
    names = ", ".join(missing)
    return (
        f"Server is missing required environment variables: {names}. "
        "Add them in Vercel Project Settings → Environment Variables and redeploy."
    )


# ---------------------------------------------------------------------------
# Configuration (env only; messages never contain values)
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class ServerConfig:
    supabase_url: str
    supabase_anon_key: str
    telegram_api_id: int
    telegram_api_hash: str
    session: str
    chat_id: int | None
    chat_title: str
    sender_filter: str


def _env(env: Mapping[str, str], name: str) -> str:
    return (env.get(name) or "").strip()


def missing_env_vars(env: Mapping[str, str]) -> list[str]:
    """Return the canonical names of missing required env vars (never their values)."""
    missing: list[str] = []
    has_anon_key = bool(
        _env(env, "SUPABASE_ANON_KEY")
        or _env(env, "VITE_SUPABASE_ANON_KEY")
        or _env(env, "VITE_SUPABASE_PUBLISHABLE_KEY")
    )
    if not has_anon_key:
        missing.append("SUPABASE_ANON_KEY")
    if not _env(env, "TELEGRAM_API_ID"):
        missing.append("TELEGRAM_API_ID")
    if not _env(env, "TELEGRAM_API_HASH"):
        missing.append("TELEGRAM_API_HASH")
    if not (_env(env, "SITE_TELEGRAM_STRING_SESSION") or _env(env, "NBC_TELEGRAM_STRING_SESSION")):
        missing.append("SITE_TELEGRAM_STRING_SESSION")
    return missing


def load_config(env: Mapping[str, str] | None = None) -> ServerConfig:
    """Resolve configuration from env; raise ConfigError naming missing/invalid vars only."""
    source = os.environ if env is None else env
    missing = missing_env_vars(source)
    if missing:
        raise ConfigError(env_error_message(missing))

    supabase_url = (
        _env(source, "SUPABASE_URL")
        or _env(source, "VITE_SUPABASE_URL")
        or DEFAULT_SUPABASE_URL
    ).rstrip("/")
    anon_key = (
        _env(source, "SUPABASE_ANON_KEY")
        or _env(source, "VITE_SUPABASE_ANON_KEY")
        or _env(source, "VITE_SUPABASE_PUBLISHABLE_KEY")
    )

    raw_api_id = _env(source, "TELEGRAM_API_ID")
    try:
        api_id = int(raw_api_id)
    except ValueError:
        raise ConfigError("TELEGRAM_API_ID must be a positive integer.") from None
    if api_id <= 0:
        raise ConfigError("TELEGRAM_API_ID must be a positive integer.")

    chat_id: int | None = None
    raw_chat_id = _env(source, "SITE_TELEGRAM_CHAT_ID")
    if raw_chat_id:
        try:
            chat_id = int(raw_chat_id)
        except ValueError:
            raise ConfigError(
                "SITE_TELEGRAM_CHAT_ID must be an integer Telegram chat id (for example -100…)."
            ) from None

    chat_title = _env(source, "SITE_TELEGRAM_CHAT_TITLE") or DEFAULT_CHAT_TITLE
    sender_filter = _env(source, "SITE_TELEGRAM_SENDER") or DEFAULT_SENDER

    return ServerConfig(
        supabase_url=supabase_url,
        supabase_anon_key=anon_key,
        telegram_api_id=api_id,
        telegram_api_hash=_env(source, "TELEGRAM_API_HASH"),
        session=_env(source, "SITE_TELEGRAM_STRING_SESSION") or _env(source, "NBC_TELEGRAM_STRING_SESSION"),
        chat_id=chat_id,
        chat_title=chat_title,
        sender_filter=sender_filter,
    )


# ---------------------------------------------------------------------------
# Date parsing / window conversion
# ---------------------------------------------------------------------------


def parse_iso_date(value: Any, field_name: str) -> date:
    if not isinstance(value, str) or not value.strip():
        raise BadRequestError(f"'{field_name}' is required and must be a date in YYYY-MM-DD format.")
    text = value.strip()
    if not _DATE_RE.fullmatch(text):
        raise BadRequestError(f"'{field_name}' must be a valid date in YYYY-MM-DD format.")
    try:
        return date.fromisoformat(text)
    except ValueError:
        raise BadRequestError(f"'{field_name}' must be a valid date in YYYY-MM-DD format.") from None


def validate_date_range(from_value: Any, to_value: Any) -> tuple[date, date]:
    if from_value is None or (isinstance(from_value, str) and not from_value.strip()):
        raise BadRequestError("'from' is required and must be a date in YYYY-MM-DD format.")
    if to_value is None or (isinstance(to_value, str) and not to_value.strip()):
        raise BadRequestError("'to' is required and must be a date in YYYY-MM-DD format.")
    from_date = parse_iso_date(from_value, "from")
    to_date = parse_iso_date(to_value, "to")
    if from_date > to_date:
        raise BadRequestError("'from' must be on or before 'to'.")
    inclusive_days = (to_date - from_date).days + 1
    if inclusive_days > MAX_RANGE_DAYS:
        raise BadRequestError(f"Date range must be {MAX_RANGE_DAYS} days or fewer.")
    return from_date, to_date


def parse_request_body(raw: bytes) -> tuple[date, date]:
    if not raw or not raw.strip():
        raise BadRequestError("Request body is required: JSON with 'from' and 'to' dates (YYYY-MM-DD).")
    try:
        data = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise BadRequestError("Request body must be valid JSON.") from None
    if not isinstance(data, dict):
        raise BadRequestError("Request body must be a JSON object with 'from' and 'to'.")
    return validate_date_range(data.get("from"), data.get("to"))


def window_to_utc(from_date: date, to_date: date, tz: tzinfo | None = None) -> tuple[datetime, datetime]:
    """Return [start_utc, end_utc_exclusive) covering inclusive local dates [from_date, to_date]."""
    zone = tz or PHNOM_PENH_TZ
    start_local = datetime(from_date.year, from_date.month, from_date.day, 0, 0, 0, tzinfo=zone)
    end_local = datetime(to_date.year, to_date.month, to_date.day, 0, 0, 0, tzinfo=zone) + timedelta(days=1)
    return start_local.astimezone(timezone.utc), end_local.astimezone(timezone.utc)


def format_local_iso(dt: datetime, tz: tzinfo | None = None) -> str:
    zone = tz or PHNOM_PENH_TZ
    aware = dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)
    return aware.astimezone(zone).isoformat(timespec="seconds")


# ---------------------------------------------------------------------------
# Message filtering / shaping
# ---------------------------------------------------------------------------


def sender_matches(display_name: str | None, sender_filter: str) -> bool:
    needle = (sender_filter or "").strip()
    if not needle:
        return True
    return needle.casefold() in (display_name or "").casefold()


def title_matches(title: str | None, needle: str) -> bool:
    target = (needle or "").strip()
    if not target:
        return False
    return target.casefold() in (title or "").casefold()


def message_to_entry(
    message_id: int,
    date_utc: datetime,
    sender_name: str | None,
    text: str | None,
    sender_filter: str,
    tz: tzinfo | None = None,
) -> dict[str, Any] | None:
    """Build one response message entry, or None if it should be filtered out."""
    if not text or not text.strip():
        return None
    if not sender_matches(sender_name, sender_filter):
        return None
    return {
        "id": int(message_id),
        "date": format_local_iso(date_utc, tz),
        "sender": sender_name or "",
        "text": text,
    }


def sort_entries_oldest_first(
    entries: list[tuple[datetime, dict[str, Any]]],
) -> list[dict[str, Any]]:
    ordered = sorted(entries, key=lambda pair: (pair[0], pair[1].get("id", 0)))
    return [entry for _, entry in ordered]


# ---------------------------------------------------------------------------
# Authentication (standard library only)
# ---------------------------------------------------------------------------


def extract_bearer_token(authorization: str | None) -> str | None:
    if not authorization or not isinstance(authorization, str):
        return None
    parts = authorization.strip().split(None, 1)
    if len(parts) != 2 or parts[0].lower() != "bearer":
        return None
    token = parts[1].strip()
    return token or None


def verify_supabase_token(
    supabase_url: str,
    anon_key: str,
    token: str,
    *,
    timeout: float = SUPABASE_VERIFY_TIMEOUT_SECONDS,
    opener: Callable[..., Any] = urllib.request.urlopen,
) -> bool:
    """Return True only when GET {SUPABASE_URL}/auth/v1/user responds 200."""
    url = supabase_url.rstrip("/") + "/auth/v1/user"
    request = urllib.request.Request(
        url,
        method="GET",
        headers={
            "apikey": anon_key,
            "Authorization": f"Bearer {token}",
            "Accept": "application/json",
        },
    )
    try:
        with opener(request, timeout=timeout) as response:
            status = getattr(response, "status", None)
            if status is None and hasattr(response, "getcode"):
                status = response.getcode()
            return int(status) == 200
    except urllib.error.HTTPError as exc:
        code = getattr(exc, "code", 0) or 0
        try:
            exc.close()
        except Exception:
            pass
        if code in (400, 401, 403):
            return False
        raise AuthVerificationError(
            f"Could not verify Supabase session (auth endpoint returned HTTP {code})."
        ) from None
    except (urllib.error.URLError, TimeoutError, OSError):
        raise AuthVerificationError(
            "Could not reach Supabase to verify the session — try again shortly."
        ) from None


# ---------------------------------------------------------------------------
# Telegram failure mapping (works with real Telethon errors or test doubles)
# ---------------------------------------------------------------------------


def classify_telegram_error(exc: BaseException) -> tuple[int, str]:
    """Map an exception to (HTTP status, human-readable message) without importing telethon."""
    if isinstance(exc, TelegramServiceError):
        return exc.status, exc.message
    if isinstance(exc, ConfigError):
        return 503, str(exc)
    if isinstance(exc, BadRequestError):
        return 400, str(exc)
    if isinstance(exc, AuthVerificationError):
        return 502, str(exc)

    name = type(exc).__name__

    if "FloodWait" in name:
        seconds = getattr(exc, "seconds", None)
        if seconds is None:
            seconds = getattr(exc, "value", 0)
        try:
            seconds_int = int(seconds)
        except (TypeError, ValueError):
            seconds_int = 0
        return (
            502,
            f"Telegram rate limit (FloodWait): retry in {seconds_int} seconds.",
        )

    if name == "AuthKeyDuplicatedError":
        return 502, SESSION_PROBLEM_MESSAGE

    if name in {
        "SessionRevokedError",
        "SessionExpiredError",
        "SessionPasswordNeededError",
        "AuthKeyUnregisteredError",
        "AuthKeyInvalidError",
        "AuthKeyError",
        "UserDeactivatedError",
        "UserDeactivatedBanError",
    }:
        return 502, SESSION_PROBLEM_MESSAGE

    if name in {"ApiIdInvalidError", "ApiIdPublishedFloodError"}:
        return (
            502,
            "Telegram API credentials are invalid — check TELEGRAM_API_ID and TELEGRAM_API_HASH in Vercel.",
        )

    if name in {
        "ChatIdInvalidError",
        "ChannelInvalidError",
        "ChannelPrivateError",
        "PeerIdInvalidError",
        "UsernameInvalidError",
        "UsernameNotOccupiedError",
        "ChatGetFailedError",
        "UserBannedInChannelError",
        "ChannelPublicGroupNaError",
    }:
        return (
            502,
            "Telegram chat was not found or is not accessible for this account — verify "
            "SITE_TELEGRAM_CHAT_ID / SITE_TELEGRAM_CHAT_TITLE and that the account has joined the group.",
        )

    if isinstance(exc, TimeoutError) or name == "TimeoutError":
        return 502, "Timed out while talking to Telegram — try again shortly."

    if isinstance(exc, (ConnectionError, OSError)):
        return 502, "Could not connect to Telegram — try again shortly."

    return 500, f"Unexpected server error ({name})."


# ---------------------------------------------------------------------------
# Telegram fetch (telethon imported lazily)
# ---------------------------------------------------------------------------


def _chat_title_of(entity: Any, dialog: Any, fallback: str) -> str:
    for candidate in (
        getattr(dialog, "name", None) if dialog is not None else None,
        getattr(entity, "title", None),
    ):
        if candidate:
            return str(candidate)
    return fallback


async def _resolve_chat(client: Any, config: ServerConfig) -> tuple[Any, str]:
    if config.chat_id is None:
        group_match = None
        channel_match = None
        async for dialog in client.iter_dialogs(limit=DIALOG_LIMIT):
            is_group = bool(getattr(dialog, "is_group", False))
            is_channel = bool(getattr(dialog, "is_channel", False))
            if not (is_group or is_channel):
                continue
            title = getattr(dialog, "name", None) or getattr(
                getattr(dialog, "entity", None), "title", ""
            )
            if not title_matches(title, config.chat_title):
                continue
            if is_group:
                group_match = dialog
                break
            if channel_match is None:
                channel_match = dialog
        chosen = group_match or channel_match
        if chosen is None:
            raise TelegramServiceError(
                502,
                f"Telegram group with a title containing '{config.chat_title}' was not found among "
                "recent dialogs — set SITE_TELEGRAM_CHAT_ID or check SITE_TELEGRAM_CHAT_TITLE.",
            )
        entity = getattr(chosen, "entity", None)
        return entity, _chat_title_of(entity, chosen, config.chat_title)

    target_dialog = None
    async for dialog in client.iter_dialogs(limit=DIALOG_LIMIT):
        if getattr(dialog, "id", None) == config.chat_id:
            target_dialog = dialog
            break
    if target_dialog is not None:
        entity = getattr(target_dialog, "entity", None)
        return entity, _chat_title_of(entity, target_dialog, str(config.chat_id))

    try:
        entity = await client.get_entity(config.chat_id)
    except Exception as exc:
        if "FloodWait" in type(exc).__name__:
            raise
        raise TelegramServiceError(
            502,
            f"Telegram chat {config.chat_id} was not found or this account cannot access it — "
            "verify SITE_TELEGRAM_CHAT_ID and that the account has joined the group.",
        ) from None
    if not hasattr(entity, "title"):
        raise TelegramServiceError(
            502,
            f"Telegram chat {config.chat_id} is not a group or channel — update SITE_TELEGRAM_CHAT_ID.",
        )
    return entity, _chat_title_of(entity, None, str(config.chat_id))


async def fetch_telegram_messages(
    config: ServerConfig,
    from_date: date,
    to_date: date,
) -> tuple[str, list[dict[str, Any]]]:
    """Connect with the dedicated StringSession and return (chat_title, messages oldest→newest)."""
    from telethon import TelegramClient, utils
    from telethon.sessions import StringSession

    start_utc, end_utc = window_to_utc(from_date, to_date)

    client = TelegramClient(
        StringSession(config.session),
        config.telegram_api_id,
        config.telegram_api_hash,
        connection_retries=1,
        request_retries=1,
        flood_sleep_threshold=0,
        receive_updates=False,
        device_model="Site Telegram API",
        system_version="Linux",
        app_version="1.0",
    )

    try:
        await client.connect()
        if not await client.is_user_authorized():
            raise TelegramServiceError(502, SESSION_PROBLEM_MESSAGE)

        entity, chat_title = await _resolve_chat(client, config)

        collected: list[tuple[datetime, dict[str, Any]]] = []
        sender_cache: dict[Any, str] = {}

        async for message in client.iter_messages(
            entity, offset_date=end_utc, limit=MESSAGE_LIMIT
        ):
            if message is None or getattr(message, "date", None) is None:
                continue
            msg_dt = message.date
            if msg_dt.tzinfo is None:
                msg_dt = msg_dt.replace(tzinfo=timezone.utc)
            msg_dt = msg_dt.astimezone(timezone.utc)
            if msg_dt >= end_utc:
                continue
            if msg_dt < start_utc:
                break

            text = getattr(message, "message", None)
            if text is None:
                text = getattr(message, "text", None) or ""
            if not text or not text.strip():
                continue

            sender_id = getattr(message, "sender_id", None)
            if sender_id in sender_cache:
                sender_name = sender_cache[sender_id]
            else:
                sender = await message.get_sender()
                sender_name = (utils.get_display_name(sender) if sender is not None else None) or ""
                sender_cache[sender_id] = sender_name

            entry = message_to_entry(
                message.id,
                msg_dt,
                sender_name,
                text,
                config.sender_filter,
            )
            if entry is not None:
                collected.append((msg_dt, entry))

        return chat_title, sort_entries_oldest_first(collected)
    finally:
        try:
            await asyncio.wait_for(asyncio.shield(client.disconnect()), timeout=5.0)
        except Exception:
            pass


def run_telegram_fetch(
    config: ServerConfig,
    from_date: date,
    to_date: date,
    *,
    timeout: float = TELEGRAM_TIMEOUT_SECONDS,
) -> tuple[str, list[dict[str, Any]]]:
    async def _runner() -> tuple[str, list[dict[str, Any]]]:
        return await asyncio.wait_for(
            fetch_telegram_messages(config, from_date, to_date), timeout=timeout
        )

    return asyncio.run(_runner())


# ---------------------------------------------------------------------------
# HTTP handler (Vercel Python runtime)
# ---------------------------------------------------------------------------


class handler(BaseHTTPRequestHandler):
    server_version = "SiteTelegram/1.0"

    def _send_json(self, status: int, payload: dict[str, Any]) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _send_error_json(self, status: int, message: str) -> None:
        self._send_json(status, error_payload(message))

    def _method_not_allowed(self) -> None:
        self.send_response(405)
        self.send_header("Allow", "POST, OPTIONS")
        self.send_header("Content-Type", "application/json; charset=utf-8")
        body = json.dumps(error_payload("Method not allowed — use POST."), ensure_ascii=False).encode(
            "utf-8"
        )
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def do_OPTIONS(self) -> None:  # noqa: N802
        # Same-origin only: no wildcard CORS headers.
        self.send_response(204)
        self.send_header("Allow", "POST, OPTIONS")
        self.send_header("Content-Length", "0")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()

    def do_GET(self) -> None:  # noqa: N802
        self._method_not_allowed()

    def do_HEAD(self) -> None:  # noqa: N802
        self._method_not_allowed()

    def do_PUT(self) -> None:  # noqa: N802
        self._method_not_allowed()

    def do_PATCH(self) -> None:  # noqa: N802
        self._method_not_allowed()

    def do_DELETE(self) -> None:  # noqa: N802
        self._method_not_allowed()

    def do_POST(self) -> None:  # noqa: N802
        try:
            config = load_config()
        except ConfigError as exc:
            self._send_error_json(503, str(exc))
            return

        token = extract_bearer_token(self.headers.get("Authorization"))
        if not token:
            self._send_error_json(
                401, "Missing or invalid Authorization header — sign in and send a Supabase bearer token."
            )
            return
        try:
            authenticated = verify_supabase_token(
                config.supabase_url, config.supabase_anon_key, token
            )
        except AuthVerificationError as exc:
            self._send_error_json(502, str(exc))
            return
        if not authenticated:
            self._send_error_json(
                401, "Invalid or expired Supabase access token — sign in again and retry."
            )
            return

        try:
            length_header = self.headers.get("Content-Length")
            try:
                length = int(length_header) if length_header else 0
            except ValueError:
                raise BadRequestError("Invalid Content-Length header.") from None
            if length < 0:
                raise BadRequestError("Invalid Content-Length header.")
            if length > MAX_BODY_BYTES:
                raise BadRequestError("Request body is too large.")
            raw_body = self.rfile.read(length) if length else b""
            from_date, to_date = parse_request_body(raw_body)
        except BadRequestError as exc:
            self._send_error_json(400, str(exc))
            return

        try:
            chat_title, messages = run_telegram_fetch(config, from_date, to_date)
        except Exception as exc:  # noqa: BLE001 - mapped to structured JSON errors
            status, message = classify_telegram_error(exc)
            if status >= 500:
                traceback.print_exc(file=sys.stderr)
            self._send_error_json(status, message)
            return

        self._send_json(200, success_payload(chat_title, messages))
