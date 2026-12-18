"""Unit tests for the pure helpers in api/site-telegram.py (no network, no telethon)."""

from __future__ import annotations

import importlib.util
import json
import sys
import unittest
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from urllib.error import HTTPError

REPO_ROOT = Path(__file__).resolve().parent.parent
API_FILE = REPO_ROOT / "api" / "site-telegram.py"


def _load_module():
    spec = importlib.util.spec_from_file_location("site_telegram", API_FILE)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules["site_telegram"] = module
    spec.loader.exec_module(module)
    return module


st = _load_module()


BASE_ENV = {
    "SUPABASE_URL": "https://example.supabase.co",
    "SUPABASE_ANON_KEY": "anon-secret-value",
    "TELEGRAM_API_ID": "123456",
    "TELEGRAM_API_HASH": "hash-secret-value",
    "SITE_TELEGRAM_STRING_SESSION": "session-secret-value",
}


class WindowTests(unittest.TestCase):
    def test_single_day_window_in_phnom_penh(self):
        start, end = st.window_to_utc(date(2026, 12, 17), date(2026, 12, 17))
        self.assertEqual(start, datetime(2026, 12, 16, 17, 0, tzinfo=timezone.utc))
        self.assertEqual(end, datetime(2026, 12, 17, 17, 0, tzinfo=timezone.utc))
        self.assertEqual((end - start), timedelta(days=1))

    def test_multi_day_window_end_is_exclusive_next_midnight(self):
        start, end = st.window_to_utc(date(2026, 12, 1), date(2026, 12, 3))
        self.assertEqual(start, datetime(2026, 11, 30, 17, 0, tzinfo=timezone.utc))
        self.assertEqual(end, datetime(2026, 12, 3, 17, 0, tzinfo=timezone.utc))

    def test_format_local_iso_has_plus_seven_offset(self):
        dt = datetime(2026, 12, 17, 0, 15, 5, tzinfo=timezone.utc)
        self.assertEqual(st.format_local_iso(dt), "2026-12-17T07:15:05+07:00")

    def test_fixed_offset_fallback_matches(self):
        fixed = timezone(timedelta(hours=7))
        start, end = st.window_to_utc(date(2026, 12, 17), date(2026, 12, 17), fixed)
        self.assertEqual(start, datetime(2026, 12, 16, 17, 0, tzinfo=timezone.utc))
        self.assertEqual(end, datetime(2026, 12, 17, 17, 0, tzinfo=timezone.utc))


class DateValidationTests(unittest.TestCase):
    def test_valid_range(self):
        self.assertEqual(
            st.validate_date_range("2026-12-01", "2026-12-31"),
            (date(2026, 12, 1), date(2026, 12, 31)),
        )

    def test_valid_single_day(self):
        self.assertEqual(
            st.validate_date_range("2026-12-17", "2026-12-17"),
            (date(2026, 12, 17), date(2026, 12, 17)),
        )

    def test_missing_or_empty_fields(self):
        for payload in (
            {},
            {"from": "2026-12-01"},
            {"to": "2026-12-01"},
            {"from": "", "to": "2026-12-01"},
            {"from": "2026-12-01", "to": "   "},
            {"from": None, "to": "2026-12-01"},
        ):
            with self.subTest(payload=payload):
                with self.assertRaises(st.BadRequestError):
                    st.validate_date_range(payload.get("from"), payload.get("to"))

    def test_invalid_dates(self):
        for value in (
            "2026-13-01",
            "2026-02-30",
            "2026-2-3",
            "17-12-2026",
            "2026/12/17",
            "not-a-date",
            20261217,
        ):
            with self.subTest(value=value):
                with self.assertRaises(st.BadRequestError):
                    st.validate_date_range(value, "2026-12-31")

    def test_from_after_to_rejected(self):
        with self.assertRaises(st.BadRequestError):
            st.validate_date_range("2026-12-18", "2026-12-17")

    def test_range_over_31_days_rejected(self):
        # 2026-12-01 .. 2027-01-01 inclusive is 32 days.
        with self.assertRaises(st.BadRequestError):
            st.validate_date_range("2026-12-01", "2027-01-01")

    def test_leap_day_accepted(self):
        self.assertEqual(
            st.validate_date_range("2028-02-28", "2028-03-01"),
            (date(2028, 2, 28), date(2028, 3, 1)),
        )

    def test_parse_request_body(self):
        raw = json.dumps({"from": "2026-12-01", "to": "2026-12-07"}).encode("utf-8")
        self.assertEqual(
            st.parse_request_body(raw),
            (date(2026, 12, 1), date(2026, 12, 7)),
        )

    def test_parse_request_body_rejects_bad_json_and_shapes(self):
        for raw in (b"", b"   ", b"{", b"[]", b'"abc"', b"null", b"\xff\xfe"):
            with self.subTest(raw=raw):
                with self.assertRaises(st.BadRequestError):
                    st.parse_request_body(raw)


class SenderFilteringTests(unittest.TestCase):
    def test_sender_case_insensitive_substring(self):
        self.assertTrue(st.sender_matches("Chin Sros", "Chin Sros"))
        self.assertTrue(st.sender_matches("CHIN SROS (Site)", "chin sros"))
        self.assertTrue(st.sender_matches("Mr. Chin Sros", "Chin Sros"))
        self.assertFalse(st.sender_matches("Someone Else", "Chin Sros"))
        self.assertFalse(st.sender_matches("", "Chin Sros"))
        self.assertFalse(st.sender_matches(None, "Chin Sros"))

    def test_message_entry_shape_and_filtering(self):
        dt = datetime(2026, 12, 17, 0, 15, 0, tzinfo=timezone.utc)
        entry = st.message_to_entry(123, dt, "Chin Sros", "Manpower: 12", "Chin Sros")
        self.assertEqual(
            entry,
            {
                "id": 123,
                "date": "2026-12-17T07:15:00+07:00",
                "sender": "Chin Sros",
                "text": "Manpower: 12",
            },
        )

    def test_message_entry_drops_empty_text_and_other_senders(self):
        dt = datetime(2026, 12, 17, 0, 15, 0, tzinfo=timezone.utc)
        self.assertIsNone(st.message_to_entry(1, dt, "Chin Sros", "", "Chin Sros"))
        self.assertIsNone(st.message_to_entry(1, dt, "Chin Sros", "   \n", "Chin Sros"))
        self.assertIsNone(st.message_to_entry(1, dt, "Chin Sros", None, "Chin Sros"))
        self.assertIsNone(st.message_to_entry(1, dt, "Other Person", "hello", "Chin Sros"))

    def test_entries_sorted_oldest_first(self):
        later = datetime(2026, 12, 17, 2, 0, tzinfo=timezone.utc)
        earlier = datetime(2026, 12, 17, 1, 0, tzinfo=timezone.utc)
        e_later = st.message_to_entry(2, later, "Chin Sros", "later", "Chin Sros")
        e_earlier = st.message_to_entry(1, earlier, "Chin Sros", "earlier", "Chin Sros")
        self.assertEqual(
            [e["id"] for e in st.sort_entries_oldest_first([(later, e_later), (earlier, e_earlier)])],
            [1, 2],
        )

    def test_title_matching(self):
        self.assertTrue(st.title_matches("ការដ្ឋាន ចំការមន-越南大使馆", "越南大使馆"))
        self.assertFalse(st.title_matches("Some Other Group", "越南大使馆"))
        self.assertFalse(st.title_matches("越南大使馆", ""))


class EnvConfigTests(unittest.TestCase):
    def test_missing_vars_listed_by_name_without_values(self):
        secret_env = {
            "SUPABASE_URL": "https://example.supabase.co",
            "TELEGRAM_API_HASH": "super-secret-hash",
            "TELEGRAM_API_ID": "",
            "SUPABASE_ANON_KEY": "",
            "SITE_TELEGRAM_STRING_SESSION": "",
        }
        missing = st.missing_env_vars(secret_env)
        self.assertEqual(
            missing,
            ["SUPABASE_ANON_KEY", "TELEGRAM_API_ID", "SITE_TELEGRAM_STRING_SESSION"],
        )
        with self.assertRaises(st.ConfigError) as ctx:
            st.load_config(secret_env)
        message = str(ctx.exception)
        for name in missing:
            self.assertIn(name, message)
        self.assertNotIn("super-secret-hash", message)

    def test_all_missing_message_names_all_required_vars(self):
        missing = st.missing_env_vars({})
        self.assertEqual(
            missing,
            [
                "SUPABASE_ANON_KEY",
                "TELEGRAM_API_ID",
                "TELEGRAM_API_HASH",
                "SITE_TELEGRAM_STRING_SESSION",
            ],
        )
        message = st.env_error_message(missing)
        for name in missing:
            self.assertIn(name, message)

    def test_fallbacks_and_defaults(self):
        env = {
            "VITE_SUPABASE_URL": "https://vite.supabase.co/",
            "VITE_SUPABASE_PUBLISHABLE_KEY": "publishable-key",
            "TELEGRAM_API_ID": "98765",
            "TELEGRAM_API_HASH": "hash",
            "SITE_TELEGRAM_STRING_SESSION": "session",
        }
        cfg = st.load_config(env)
        self.assertEqual(cfg.supabase_url, "https://vite.supabase.co")
        self.assertEqual(cfg.supabase_anon_key, "publishable-key")
        self.assertEqual(cfg.telegram_api_id, 98765)
        self.assertIsNone(cfg.chat_id)
        self.assertEqual(cfg.chat_title, "越南大使馆")
        self.assertEqual(cfg.sender_filter, "Chin Sros")

    def test_url_defaults_when_completely_unset(self):
        env = dict(BASE_ENV)
        env.pop("SUPABASE_URL")
        cfg = st.load_config(env)
        self.assertEqual(cfg.supabase_url, "https://nlcpjdokfvawlpzyfytx.supabase.co")

    def test_invalid_api_id_or_chat_id_messages_hide_values(self):
        bad_id_env = dict(BASE_ENV, TELEGRAM_API_ID="not-a-number-secret")
        with self.assertRaises(st.ConfigError) as ctx:
            st.load_config(bad_id_env)
        self.assertIn("TELEGRAM_API_ID", str(ctx.exception))
        self.assertNotIn("not-a-number-secret", str(ctx.exception))

        bad_chat_env = dict(BASE_ENV, SITE_TELEGRAM_CHAT_ID="abc-secret")
        with self.assertRaises(st.ConfigError) as ctx:
            st.load_config(bad_chat_env)
        self.assertIn("SITE_TELEGRAM_CHAT_ID", str(ctx.exception))
        self.assertNotIn("abc-secret", str(ctx.exception))

    def test_optional_chat_id_and_sender_override(self):
        env = dict(
            BASE_ENV,
            SITE_TELEGRAM_CHAT_ID="-1001234567890",
            SITE_TELEGRAM_CHAT_TITLE="Custom Group",
            SITE_TELEGRAM_SENDER="Other Sender",
        )
        cfg = st.load_config(env)
        self.assertEqual(cfg.chat_id, -1001234567890)
        self.assertEqual(cfg.chat_title, "Custom Group")
        self.assertEqual(cfg.sender_filter, "Other Sender")


class ErrorJsonTests(unittest.TestCase):
    def test_error_and_success_payload_shape(self):
        self.assertEqual(
            st.error_payload("Something went wrong"),
            {"ok": False, "error": "Something went wrong"},
        )
        payload = st.success_payload("Group", [{"id": 1}])
        self.assertEqual(payload, {"ok": True, "chat": "Group", "messages": [{"id": 1}]})

    def test_extract_bearer_token(self):
        self.assertEqual(st.extract_bearer_token("Bearer abc.def"), "abc.def")
        self.assertEqual(st.extract_bearer_token("bearer   abc"), "abc")
        self.assertIsNone(st.extract_bearer_token(None))
        self.assertIsNone(st.extract_bearer_token(""))
        self.assertIsNone(st.extract_bearer_token("Basic abc"))
        self.assertIsNone(st.extract_bearer_token("Bearer   "))

    def test_classify_telegram_errors(self):
        class AuthKeyDuplicatedError(Exception):
            pass

        class FloodWaitError(Exception):
            def __init__(self, seconds):
                super().__init__("flood")
                self.seconds = seconds

        class SessionRevokedError(Exception):
            pass

        class ChatIdInvalidError(Exception):
            pass

        class WeirdError(Exception):
            pass

        status, msg = st.classify_telegram_error(AuthKeyDuplicatedError("x"))
        self.assertEqual(status, 502)
        self.assertIn("scripts/site-telegram-session.py", msg)
        self.assertIn("SITE_TELEGRAM_STRING_SESSION", msg)

        status, msg = st.classify_telegram_error(FloodWaitError(42))
        self.assertEqual(status, 502)
        self.assertIn("42", msg)
        self.assertIn("seconds", msg)

        status, msg = st.classify_telegram_error(SessionRevokedError("x"))
        self.assertEqual(status, 502)
        self.assertIn("SITE_TELEGRAM_STRING_SESSION", msg)

        status, msg = st.classify_telegram_error(ChatIdInvalidError("x"))
        self.assertEqual(status, 502)
        self.assertIn("SITE_TELEGRAM_CHAT_ID", msg)

        status, msg = st.classify_telegram_error(WeirdError("x"))
        self.assertEqual(status, 500)
        self.assertIn("WeirdError", msg)

        status, msg = st.classify_telegram_error(
            st.TelegramServiceError(502, "custom failure")
        )
        self.assertEqual((status, msg), (502, "custom failure"))

        status, msg = st.classify_telegram_error(
            st.ConfigError("Server is missing required environment variables: X.")
        )
        self.assertEqual(status, 503)
        self.assertIn("X", msg)


class _FakeResponse:
    def __init__(self, status_code: int):
        self.status = status_code

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


class SupabaseVerifyTests(unittest.TestCase):
    def test_200_is_authenticated_and_sends_expected_headers(self):
        captured = {}

        def fake_opener(request, timeout):
            captured["url"] = request.full_url
            captured["headers"] = {k.lower(): v for k, v in request.header_items()}
            captured["timeout"] = timeout
            return _FakeResponse(200)

        ok = st.verify_supabase_token(
            "https://proj.supabase.co/", "anon-key", "user-token", opener=fake_opener
        )
        self.assertTrue(ok)
        self.assertEqual(captured["url"], "https://proj.supabase.co/auth/v1/user")
        self.assertEqual(captured["headers"]["apikey"], "anon-key")
        self.assertEqual(captured["headers"]["authorization"], "Bearer user-token")

    def test_401_returns_false(self):
        def fake_opener(request, timeout):
            raise HTTPError(request.full_url, 401, "Unauthorized", {}, None)

        self.assertFalse(
            st.verify_supabase_token(
                "https://proj.supabase.co", "anon-key", "bad", opener=fake_opener
            )
        )

    def test_network_error_raises_auth_verification_error(self):
        def fake_opener(request, timeout):
            raise OSError("network down")

        with self.assertRaises(st.AuthVerificationError):
            st.verify_supabase_token(
                "https://proj.supabase.co", "anon-key", "tok", opener=fake_opener
            )


if __name__ == "__main__":
    unittest.main()
