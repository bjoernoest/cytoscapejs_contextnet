"""The Python side: import, props, packaged files."""

import json
from pathlib import Path

import pytest

import dash_contextnet
from dash_contextnet import ContextNet

PACKAGE = Path(dash_contextnet.__file__).parent
PROJECT = PACKAGE.parent

INPUT_PROPS = [
    "data",
    "compartment_mode",
    "context",
    "layout",
    "edge_layers",
    "edge_view",
    "bubble_by",
    "bubble_min_species",
    "bubble_avoid",
    "hints",
    "semantic_zoom",
    "keyboard",
    "overlay_click",
    "stylesheet",
    "cytoscape_options",
    "compute_metrics",
    "export_request",
]
OUTPUT_PROPS = ["selection", "metrics", "last_event", "network_info", "error", "export_result"]


def test_version():
    assert dash_contextnet.__version__ == "0.2.1"
    package_json = PROJECT / "package.json"
    if package_json.exists():  # in the source tree, not in an installed wheel
        assert json.loads(package_json.read_text())["version"] == dash_contextnet.__version__


def test_props():
    component = ContextNet(
        id="net",
        data={"nodes": [{"id": "A"}], "edges": []},
        compartment_mode="clones",
        context={"condition": "c1", "threshold": 1, "maxP": 0.05, "unmeasured": "keep"},
        layout={"incremental": True},
        bubble_by="compartment",
        bubble_min_species=2,
        bubble_avoid="auto",
        hints="territories",
    )
    props = component.to_plotly_json()
    assert props["type"] == "ContextNet"
    assert props["namespace"] == "dash_contextnet"
    assert props["props"]["compartment_mode"] == "clones"
    assert props["props"]["context"]["maxP"] == 0.05
    for name in INPUT_PROPS + OUTPUT_PROPS + ["id", "style", "className"]:
        assert name in component._prop_names, name


def test_unknown_prop_is_rejected():
    with pytest.raises(TypeError):
        ContextNet(id="net", compartmentMode="pie")


def test_bundle_is_packaged():
    names = {entry["relative_package_path"] for entry in ContextNet._js_dist}
    assert "dash_contextnet.min.js" in names
    for name in names:
        assert (PACKAGE / name).stat().st_size > 0, name
    bundle = (PACKAGE / "dash_contextnet.min.js").read_text(encoding="utf-8")
    assert "dash_contextnet" in bundle


def test_third_party_licences():
    text = (PACKAGE / "THIRD_PARTY_LICENSES.txt").read_text(encoding="utf-8")
    for package in [
        "cytoscape",
        "cytoscape-fcose",
        "cose-base",
        "layout-base",
        "cytoscape-bubblesets",
        "cytoscape-layers",
        "bubblesets-js",
        "lodash.throttle",
        "prop-types",
        "cytoscape-contextnet",
    ]:
        assert f"\n  {package} " in text, package
    assert "Permission is hereby granted" in text


def test_app_layout_serialises():
    from dash import Dash, html

    app = Dash(__name__)
    app.layout = html.Div([ContextNet(id="net", data={"nodes": [], "edges": []})])
    assert "ContextNet" in json.dumps(app.layout.to_plotly_json(), default=lambda o: o.to_plotly_json())
