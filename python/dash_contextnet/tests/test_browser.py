"""Render the component in Chromium (Playwright): switch mode and context, select, export.

Runs tests/app_for_tests.py in a subprocess: with Dash's default React, with React 19, and in debug mode.
Needs `playwright install chromium`; skipped when Playwright is not installed.
"""

import json
import os
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

import pytest

sync_api = pytest.importorskip("playwright.sync_api")

APP = Path(__file__).with_name("app_for_tests.py")


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


CONFIGS = {
    "react-default": {},
    "react-19": {"REACT_VERSION": "19.2.4"},
    # Dash dev tools check every prop the component writes against its declared prop types.
    "debug": {"DASH_DEBUG": "1"},
}


@pytest.fixture(scope="module", params=list(CONFIGS), ids=list(CONFIGS))
def server(request):
    react = CONFIGS[request.param].get("REACT_VERSION")
    if react:
        from dash import _dash_renderer

        if react not in getattr(_dash_renderer, "_available_react_versions", ()):
            pytest.skip(f"this Dash has no React {react}")
    port = free_port()
    env = {**os.environ, **CONFIGS[request.param]}
    proc = subprocess.Popen([sys.executable, str(APP), str(port)], env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    url = f"http://127.0.0.1:{port}/"
    for _ in range(100):
        try:
            urllib.request.urlopen(url, timeout=1)
            break
        except OSError:
            if proc.poll() is not None:
                raise RuntimeError(proc.stdout.read().decode())
            time.sleep(0.2)
    yield url
    proc.terminate()
    proc.wait(10)


@pytest.fixture(scope="module")
def browser():
    with sync_api.sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        yield browser
        browser.close()


@pytest.fixture
def page(browser, server):
    page = browser.new_page(viewport={"width": 1000, "height": 900})
    errors = []
    page.on("pageerror", lambda err: errors.append(str(err)))
    page.goto(server)
    yield page
    assert not errors, errors
    # Dev tools (debug config only) count prop-type and callback errors here.
    assert page.locator(".test-devtools-error-count").count() == 0
    page.close()


def read(page, name, predicate=lambda value: value is not None, timeout=15):
    """Wait until the JSON in #out-<name> satisfies predicate, return it."""
    deadline = time.time() + timeout
    value = None
    while time.time() < deadline:
        text = page.locator(f"#out-{name}").inner_text()
        value = json.loads(text) if text else None
        if predicate(value):
            return value
        time.sleep(0.1)
    raise AssertionError(f"#out-{name} never matched, last value: {value!r}")


def node_point(page, node_id):
    """Page coordinates of a node (the container exposes the Cytoscape core for clientside code)."""
    return page.evaluate(
        """(id) => {
            const el = document.getElementById('net');
            const box = el.getBoundingClientRect();
            const pos = el.cy.getElementById(id).renderedPosition();
            return {x: box.left + pos.x, y: box.top + pos.y};
        }""",
        node_id,
    )


def test_render_mode_context_selection(page):
    info = read(page, "info", lambda v: v and v["visible"]["nodes"] == 4)
    assert info["mode"] == "pie"
    assert info["conditions"] == ["c1"]
    assert info["overlayKeys"] == ["compartment", "pathway"]
    assert info["context"] is None
    metrics = read(page, "metrics")
    assert metrics["visibleNodes"] == 4 and metrics["visibleEdges"] == 3
    assert read(page, "error", lambda v: True) is None

    # Mode: B is in two compartments, so 'clones' draws it twice.
    page.get_by_label("clones").check()
    info = read(page, "info", lambda v: v["mode"] == "clones")
    assert info["visible"]["nodes"] == 5
    assert read(page, "event", lambda v: v and v["type"] == "layout")["mode"] == "clones"

    # Context: |log2FC| >= 1 keeps A and C; B (0.1) and D (no value) are hidden.
    page.get_by_label("c1").check()
    info = read(page, "info", lambda v: v["context"] is not None)
    assert info["context"]["activeNodes"] == 2
    assert info["context"]["visibleNodes"] == 2
    assert read(page, "metrics", lambda v: v["visibleNodes"] == 2)["visibleEdges"] == 0

    page.get_by_label("pie").check()
    read(page, "info", lambda v: v["mode"] == "pie" and v["visible"]["nodes"] == 2)

    # Click a node: the selection comes back to Python.
    point = node_point(page, "A")
    page.mouse.click(point["x"], point["y"])
    selection = read(page, "selection", lambda v: v and v["proteins"])
    assert selection["proteins"] == ["A"]
    assert selection["source"] == "click"

    # Python -> browser: select C.
    page.get_by_text("select C").click()
    selection = read(page, "selection", lambda v: v and v["proteins"] == ["C"])
    assert page.evaluate("document.getElementById('net').cy.$('#C').selected()")

    # Clearing the context shows everything again.
    page.get_by_label("none").first.check()
    read(page, "info", lambda v: v["context"] is None and v["visible"]["nodes"] == 4)


def test_bubbles_and_errors(page):
    read(page, "info")
    page.get_by_label("pathway").check()
    read(page, "event", lambda v: v and v["type"] == "overlay" and v["bubbleBy"] == "pathway")
    page.get_by_label("nope").check()
    error = read(page, "error", lambda v: v)
    assert "bubble_by" in error and "nope" in error


@pytest.mark.parametrize("fmt", ["png", "svg"])
def test_export(page, fmt):
    read(page, "info")
    page.get_by_text(f"export {fmt}").click()
    result = read(page, "export", lambda v: v)
    if fmt == "png":
        assert result["type"] == "image/png" and result["base64"] is True
        assert result["head"].startswith("iVBORw0KGgo")  # PNG signature, base64
    else:
        assert result["type"] == "image/svg+xml" and result["base64"] is False
        assert result["head"].startswith("<svg") or result["head"].startswith("<?xml")
    assert result["filename"] == f"contextnet.{fmt}"
    assert result["length"] > 500
    assert result["request_after"] is None
