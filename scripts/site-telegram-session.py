#!/usr/bin/env python3
"""Create a dedicated Telegram StringSession for the site workspace Telegram endpoint.

Run locally once:
    pip install "telethon>=1.38.0"
    python scripts/site-telegram-session.py

Optional: pass a title search text (default: 越南大使馆) to list matching dialogs
so you can copy SITE_TELEGRAM_CHAT_ID:
    python scripts/site-telegram-session.py "越南大使馆"

The session is kept only in memory and printed once; it is never written to disk.
Store the printed value as the Vercel env var SITE_TELEGRAM_STRING_SESSION and never commit it.
"""

from __future__ import annotations

import argparse
import asyncio
import os
import sys

try:
    from telethon import TelegramClient
    from telethon.sessions import StringSession
except ImportError:
    print(
        'Missing dependency: telethon. Install it first with: pip install "telethon>=1.38.0"',
        file=sys.stderr,
    )
    raise SystemExit(1)


def _configure_stdout() -> None:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError):
            pass


def _prompt_api_credentials() -> tuple[int, str]:
    raw_id = (os.environ.get("TELEGRAM_API_ID") or "").strip()
    while not raw_id:
        raw_id = input("Telegram API ID (from https://my.telegram.org): ").strip()
    try:
        api_id = int(raw_id)
    except ValueError:
        print("API ID must be a number.", file=sys.stderr)
        raise SystemExit(1)
    if api_id <= 0:
        print("API ID must be a positive number.", file=sys.stderr)
        raise SystemExit(1)

    api_hash = (os.environ.get("TELEGRAM_API_HASH") or "").strip()
    while not api_hash:
        api_hash = input("Telegram API Hash: ").strip()
    return api_id, api_hash


async def _run(pattern: str) -> int:
    api_id, api_hash = _prompt_api_credentials()

    # StringSession() keeps the auth key in memory only - no .session file is created.
    client = TelegramClient(StringSession(), api_id, api_hash)
    await client.connect()
    try:
        await client.start(
            phone=lambda: input("Phone number (international format, e.g. +855...): ").strip()
        )
        session_string = StringSession.save(client.session)

        print()
        print("=" * 72)
        print("SITE_TELEGRAM_STRING_SESSION (store as a Vercel env var, never commit it):")
        print(session_string)
        print("=" * 72)
        print(
            "WARNING: This string grants full access to your Telegram account. "
            "Store it only as a Vercel environment variable (SITE_TELEGRAM_STRING_SESSION).\n"
            "Use a DEDICATED session for this endpoint: do not reuse the nbc bot session and "
            "never use the same session from two machines or services at the same time "
            "(that causes AuthKeyDuplicatedError and revokes the session)."
        )
        print()

        print(f"Dialogs whose title contains {pattern!r} (copy the id for SITE_TELEGRAM_CHAT_ID):")
        found = 0
        async for dialog in client.iter_dialogs(limit=300):
            if dialog.is_group or dialog.is_channel:
                title = dialog.name or getattr(dialog.entity, "title", "") or ""
                if pattern.casefold() in title.casefold():
                    print(f"{dialog.id}\t{title}")
                    found += 1
        if found == 0:
            print(f"(none found in the first 300 dialogs for {pattern!r})")
        return 0
    finally:
        await client.disconnect()


def main() -> int:
    _configure_stdout()
    parser = argparse.ArgumentParser(
        description="Create a dedicated Telegram StringSession and list matching group dialogs."
    )
    parser.add_argument(
        "pattern",
        nargs="?",
        default="越南大使馆",
        help='Dialog title text to search for (default: "越南大使馆")',
    )
    args = parser.parse_args()
    try:
        return asyncio.run(_run(args.pattern.strip() or "越南大使馆"))
    except KeyboardInterrupt:
        print("\nCancelled.", file=sys.stderr)
        return 130


if __name__ == "__main__":
    raise SystemExit(main())
