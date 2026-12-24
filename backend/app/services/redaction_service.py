import re
from urllib.parse import unquote, unquote_plus, urlsplit, urlunsplit


class RedactionService:
    """Remove credential-shaped values before evidence, prompts, or UI output persist."""

    _patterns = (
        (re.compile(r"(?i)([?&](?:sig|signature)=)[^&\s\"'<>]*"), r"\1[REDACTED_SIGNATURE]"),
        (
            re.compile(
                r"-----BEGIN [A-Z0-9 ]{0,64}PRIVATE KEY-----"
                r"(?:[\s\S]*?-----END [A-Z0-9 ]{0,64}PRIVATE KEY-----|[\s\S]*\Z)"
            ),
            "[REDACTED_PRIVATE_KEY]",
        ),
        (re.compile(r"(?i)(authorization[\"']?\s*[:=]\s*[\"']?basic\s+)[^\r\n]+"), r"\1[REDACTED]"),
        (re.compile(r"(?i)(\bAWS_SECRET_ACCESS_KEY[\"']?\s*[:=]\s*)[^\r\n]+"), r"\1[REDACTED]"),
        (re.compile(r"(?i)(bearer\s+)[a-z0-9._~+/-]+"), r"\1[REDACTED]"),
        (re.compile(r"\bgh[pousr]_[A-Za-z0-9_]*"), "[REDACTED_GITHUB_TOKEN]"),
        (re.compile(r"\bgithub_pat_[A-Za-z0-9_]*"), "[REDACTED_GITHUB_TOKEN]"),
        (re.compile(r"\bsk-[A-Za-z0-9_-]*"), "[REDACTED_API_KEY]"),
        (re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{4,}"), "[REDACTED_AWS_ACCESS_KEY]"),
        (re.compile(r"\bya29\.[A-Za-z0-9._~-]*"), "[REDACTED_GOOGLE_OAUTH]"),
        (re.compile(r"\bAIza[A-Za-z0-9_-]{4,}"), "[REDACTED_GOOGLE_API_KEY]"),
        (re.compile(r"\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9_]*"), "[REDACTED_STRIPE_KEY]"),
        (re.compile(r"\bxox(?:[abprs]|o)-[A-Za-z0-9-]*"), "[REDACTED_SLACK_TOKEN]"),
        (re.compile(r"\beyJ[A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]*){0,2}"), "[REDACTED_JWT]"),
        (re.compile(r"(?i)(mongodb(?:\+srv)?://)[^\s'\"]+"), r"\1[REDACTED]"),
        (
            re.compile(r"(?i)\b(?:postgres(?:ql)?|mysql|redis|rediss|amqp|amqps)://[^\s'\"]+"),
            "[REDACTED_CONNECTION_STRING]",
        ),
        # Quoted values may contain whitespace, escaped quotes or newlines. Treat
        # unterminated quotes conservatively through the remaining bounded input.
        (
            re.compile(
                r"""(?i)((?<![A-Za-z0-9_-])[A-Za-z0-9_-]{0,256}(?:password|secret|token|api[_-]?key)["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?|[^\s,;]+)"""
            ),
            r"\1[REDACTED]",
        ),
        # An overlong assignment identifier is suspicious regardless of its
        # suffix. Mask its entire value; possessive quantifier scans the token
        # exactly once and avoids backtracking over the long identifier.
        (
            re.compile(
                r"""(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{257,}+["']?\s*[:=]\s*(?:"(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?|[^\s,;]+)"""
            ),
            "[REDACTED_OVERSIZE_ASSIGNMENT]",
        ),
    )

    _url_pattern = re.compile(r"(?i)\b[a-z][a-z0-9+.-]{0,31}://[^\s\"'<>]+")
    _sensitive_query_names = {
        "sig",
        "signature",
        "xamzsignature",
        "xgoogsignature",
        "xamzcredential",
        "xgoogcredential",
        "xamzsecuritytoken",
        "token",
        "accesstoken",
        "refreshtoken",
        "idtoken",
        "apikey",
        "key",
        "secret",
        "password",
        "authorization",
        "credential",
        "auth",
        "code",
        "sas",
        "sessiontoken",
    }

    @staticmethod
    def _decode_name(value: str) -> str:
        for _ in range(3):
            decoded = unquote_plus(value)
            if decoded == value:
                break
            value = decoded
        return value

    @classmethod
    def _sanitize_url(cls, match: re.Match) -> str:
        raw = match.group(0)
        if len(raw) > 8_192:
            return "[REDACTED_OVERSIZE_URL]"
        try:
            parsed = urlsplit(raw)
            authority = parsed.netloc
            for _ in range(3):
                decoded = unquote(authority)
                if decoded == authority:
                    break
                authority = decoded
            if "@" in authority:
                authority = "REDACTED_USERINFO@" + authority.rsplit("@", 1)[-1]
            if any(ch in authority for ch in "/\\?#\r\n\t ") or "%" in authority:
                return "[REDACTED_URL]"
            safe_query = []
            for value in re.split(r"[&;]", parsed.query) if parsed.query else []:
                key, separator, _val = value.partition("=")
                decoded_name = cls._decode_name(key)
                normalized = re.sub(r"[^a-z0-9]", "", decoded_name.casefold())
                if not separator or any(ch in decoded_name for ch in "=&;%"):
                    # Opaque query tokens and ambiguous encoded separators are
                    # never retained as raw evidence.
                    return urlunsplit((parsed.scheme, authority, parsed.path, "[REDACTED_QUERY]", ""))
                if normalized in cls._sensitive_query_names or normalized.endswith(
                    ("signature", "token", "secret", "password", "credential", "apikey")
                ):
                    value = key + "=[REDACTED]"
                safe_query.append(value)
            return urlunsplit(
                (
                    parsed.scheme,
                    authority,
                    parsed.path,
                    "&".join(safe_query),
                    "[REDACTED_FRAGMENT]" if parsed.fragment else "",
                )
            )
        except (TypeError, ValueError, UnicodeError):
            return "[REDACTED_URL]"

    def redact(self, value: str) -> str:
        result = self._url_pattern.sub(self._sanitize_url, value) if "://" in value else value
        for pattern, replacement in self._patterns:
            result = pattern.sub(replacement, result)
        return result
