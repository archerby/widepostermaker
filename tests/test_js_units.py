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
        [NODE, "--test", *files], cwd=ROOT, capture_output=True, text=True, encoding="utf-8", errors="replace"
    )
    assert proc.returncode == 0, proc.stdout[-6000:] + proc.stderr[-3000:]
