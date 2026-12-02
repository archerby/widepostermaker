"""Run the Node unit tests (tests/js/*.test.mjs) and check ZIP interop with Python's zipfile."""

from __future__ import annotations

import pathlib
import shutil
import subprocess
import zipfile

import pytest

ROOT = pathlib.Path(__file__).resolve().parent.parent
NODE = shutil.which("node")
pytestmark = pytest.mark.skipif(NODE is None, reason="node is not installed")


def test_node_unit_tests_pass() -> None:
    files = sorted(str(p.relative_to(ROOT)) for p in (ROOT / "tests" / "js").glob("*.test.mjs"))
    assert files, "no tests/js/*.test.mjs found"
    proc = subprocess.run(
        [NODE, "--test", *files],
        cwd=ROOT,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=300,
    )
    assert proc.returncode == 0, proc.stdout[-6000:] + proc.stderr[-3000:]


def test_zip_writer_interop_with_python(tmp_path: pathlib.Path) -> None:
    out = tmp_path / "t.zip"
    proc = subprocess.run(
        [NODE, "tests/js/write_zip_fixture.mjs", str(out)],
        cwd=ROOT,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=300,
    )
    assert proc.returncode == 0, proc.stderr
    with zipfile.ZipFile(out) as zf:
        assert zf.testzip() is None
        assert zf.namelist() == ["a.pdf", "пример_p1-3.pdf", "empty.txt"]
        assert zf.read("a.pdf") == b"%PDF-1.7 hello"
        assert zf.read("пример_p1-3.pdf") == bytes(i % 256 for i in range(1024))
        assert zf.read("empty.txt") == b""
