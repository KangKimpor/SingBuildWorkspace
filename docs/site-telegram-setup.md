# Site Telegram → Daily Manpower setup

The workspace has a **Telegram** button that reads daily manpower messages from a site Telegram group. The browser never talks to Telegram directly: it calls the same-origin Vercel function `POST /api/site-telegram`, which verifies the signed-in Supabase user, reads recent messages with Telethon using a dedicated Telegram session, and returns the raw messages for the browser-side parser.

## Vercel environment variables

Set these in **Vercel → Project Settings → Environment Variables** (Production, and Preview if you use preview deployments). Names only — never commit values.

| Variable | Required | Notes |
| --- | --- | --- |
| `TELEGRAM_API_ID` | Yes | From https://my.telegram.org → API development tools |
| `TELEGRAM_API_HASH` | Yes | Same page |
| `SITE_TELEGRAM_STRING_SESSION` | Yes* | Printed by the session helper below. *Falls back to `NBC_TELEGRAM_STRING_SESSION` (same value as the `nbc-weekly-report-bot` project), so you can reuse that project's `TELEGRAM_API_ID`, `TELEGRAM_API_HASH` and session as-is. Caveat: if the bot's GitHub Action and this endpoint use one session at the same moment Telegram may revoke it — then create a dedicated one with the helper |
| `SITE_TELEGRAM_CHAT_ID` | No | Integer group id (e.g. `-100…`) printed by the session helper. When unset, the function scans the first 300 dialogs for the title in `SITE_TELEGRAM_CHAT_TITLE` |
| `SITE_TELEGRAM_CHAT_TITLE` | No | Default `越南大使馆` (used only when `SITE_TELEGRAM_CHAT_ID` is unset) |
| `SITE_TELEGRAM_SENDER` | No | Default `Chin Sros`; case-insensitive substring match on the sender display name |
| `SUPABASE_URL` | No | Defaults to the project URL; falls back to `VITE_SUPABASE_URL` |
| `SUPABASE_ANON_KEY` | Yes* | Falls back to `VITE_SUPABASE_ANON_KEY` / `VITE_SUPABASE_PUBLISHABLE_KEY`; used as the `apikey` header when verifying user tokens |

\* Required unless one of the Vite frontend variables is already configured in Vercel. The function returns `503` naming exactly which variables are missing.

## Steps

1. On your own machine, install Telethon and run the session helper:

   ```powershell
   pip install "telethon>=1.38.0"
   python scripts/site-telegram-session.py
   ```

   You can pre-set `TELEGRAM_API_ID` / `TELEGRAM_API_HASH` in the shell, or enter them when prompted. Enter the phone number, login code and 2FA password if asked. The helper prints:
   - the `SITE_TELEGRAM_STRING_SESSION` value (keep it secret; never commit it),
   - a list of matching group dialogs as `id<TAB>title`.

   The session exists only in memory and is never written to disk.

2. Copy the group id printed next to `ការដ្ឋាន ចំការមន-越南大使馆` and use it as `SITE_TELEGRAM_CHAT_ID` (recommended — it avoids scanning dialogs on every request). To search another title:

   ```powershell
   python scripts/site-telegram-session.py "Some Group Title"
   ```

3. Add the environment variables above in Vercel, then **redeploy** so the function picks them up.

4. Sign in to the deployed site and use the Telegram button in the workspace. The request body is `{"from":"YYYY-MM-DD","to":"YYYY-MM-DD"}` (inclusive dates in Asia/Phnom_Penh, max 31 days).

## Rotating or revoking the session

If the endpoint reports a revoked/unauthorized session, `AuthKeyDuplicated`, or you suspect the string leaked:

1. Run `python scripts/site-telegram-session.py` again to create a fresh session.
2. Replace `SITE_TELEGRAM_STRING_SESSION` in Vercel with the new value.
3. Redeploy. Optionally revoke the old session in Telegram: **Settings → Devices → Active Sessions**.

## Important session rules

- Use a **dedicated** session for this endpoint. Never reuse the nbc bot's `NBC_TELEGRAM_STRING_SESSION` / `TELEGRAM_STRING_SESSION`.
- **One session must not be used by two machines or services at once.** Concurrent use of the same auth key (for example local runs plus Vercel, or two deployments) triggers `AuthKeyDuplicatedError` and Telegram revokes the session.
- Local `pnpm dev` has no `/api` — Vite does not serve the Python function. Use `vercel dev` or test against the deployed site.

## Endpoint errors

All errors are JSON `{"ok":false,"error":"…"}`: `400` invalid body/date range, `401` missing or invalid Supabase token, `405` non-POST, `503` missing env vars (names only), `502`/`500` Telegram failures (revoked session, chat not found, FloodWait with seconds, timeout). `OPTIONS` returns `204` with no wildcard CORS headers.
