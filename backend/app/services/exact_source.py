"""Exact UTF-8 bytes for review and approval; never normalize newlines."""

import difflib
import hashlib
from pathlib import Path


class UnsupportedSource(ValueError):
    """Source cannot be represented safely by the text-patch workflow."""


def decode_source(raw: bytes) -> str:
    try:
        text = raw.decode("utf-8", errors="strict")
    except UnicodeDecodeError:
        raise UnsupportedSource("Source is not valid UTF-8") from None
    if "\x00" in text:
        raise UnsupportedSource("Binary source is not supported by the text workflow")
    return text


def read_exact_source(path: Path) -> str:
    return decode_source(path.read_bytes())


def raw_file_sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def line_convention(text: str) -> str:
    has_crlf = "\r\n" in text
    remainder = text.replace("\r\n", "")
    if "\r" in remainder or (has_crlf and "\n" in remainder):
        return "mixed"
    if has_crlf:
        return "CRLF"
    return "LF" if "\n" in remainder else "none"


def require_patchable(original: str, proposed: str | None = None) -> None:
    old = line_convention(original)
    if old == "mixed":
        raise UnsupportedSource("Mixed or lone CR line endings require an explicit conversion outside this workflow")
    if proposed is not None:
        # Reject malformed Unicode from JSON and binary text before a write.
        try:
            decode_source(proposed.encode("utf-8", errors="strict"))
        except UnicodeEncodeError:
            raise UnsupportedSource("Proposed source is not valid UTF-8") from None
        new = line_convention(proposed)
        if new == "mixed" or (old != "none" and new != "none" and old != new):
            raise UnsupportedSource("Proposed source would change the original line-ending convention")


def _lf_lines(text: str) -> list[str]:
    parts = text.split("\n")
    lines = [part + "\n" for part in parts[:-1]]
    if parts[-1]:
        lines.append(parts[-1])
    return lines


def exact_unified_diff(original: str, proposed: str, *, old_path: str, new_path: str) -> str:
    # Git patch lines use LF boundaries; U+2028 and other Unicode characters
    # are source data, not line separators. Preserve CRLF as literal source
    # bytes and annotate missing final newline rather than merging diff lines.
    result = []
    for line in difflib.unified_diff(_lf_lines(original), _lf_lines(proposed), fromfile=old_path, tofile=new_path):
        result.append(line if line.endswith("\n") else line + "\n\\ No newline at end of file\n")
    return "".join(result)
