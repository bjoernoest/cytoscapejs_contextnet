"""ContextNet inside Plotly Dash, without a custom Dash component.

The built browser bundle is served from ``assets/`` and driven by a clientside
callback (``assets/90-contextnet-dash.js``). Python supplies the network data and
reads metrics and the selection back through ``dcc.Store``.

Run ``npm install && npm run build`` in the repository root first, then::

    pip install -r requirements.txt
    python app.py
"""

import json
import os
import shutil
from pathlib import Path

import dash_mantine_components as dmc
from dash import Dash, Input, Output, dcc, html

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
ASSETS = HERE / "assets"

# Dash loads assets/*.js in alphabetical order, so the numeric prefixes fix the
# load order: Cytoscape first, then the layout and bubble plugins, then ContextNet.
# Every plugin registers itself when it finds window.cytoscape.
VENDOR = {
    "00-cytoscape.min.js": "node_modules/cytoscape/dist/cytoscape.min.js",
    "10-layout-base.js": "node_modules/layout-base/layout-base.js",
    "11-cose-base.js": "node_modules/cose-base/cose-base.js",
    "12-cytoscape-fcose.js": "node_modules/cytoscape-fcose/cytoscape-fcose.js",
    "20-bubblesets.min.js": "node_modules/bubblesets-js/build/index.umd.min.js",
    "21-cytoscape-layers.min.js": "node_modules/cytoscape-layers/build/index.umd.min.js",
    "22-cytoscape-bubblesets.min.js": "node_modules/cytoscape-bubblesets/build/index.umd.min.js",
    # Renamed: Dash only serves .js files, the build emits .umd.cjs.
    "30-cytoscape-contextnet.js": "dist/cytoscape-contextnet.umd.cjs",
}


def sync_assets() -> None:
    """Copy the browser bundles into assets/ (they are not committed)."""
    for name, source in VENDOR.items():
        src = ROOT / source
        if not src.exists():
            raise SystemExit(f"Missing {source}. Run `npm install && npm run build` in {ROOT} first.")
        dst = ASSETS / name
        if not dst.exists() or dst.stat().st_mtime < src.stat().st_mtime:
            shutil.copyfile(src, dst)


DATASETS = {
    "aba_drought": "ABA and drought signalling (with expression)",
    "photorespiration": "Photorespiration",
    "flowering_time": "Flowering time",
}
MODES = ["pie", "clones", "bubbles", "orthogroups", "orthogroup-nodes"]
HINTS = ["territories", "bubbles"]


def load_dataset(name: str) -> dict:
    with open(ROOT / "datasets" / f"{name}.json", encoding="utf-8") as handle:
        return json.load(handle)


sync_assets()
app = Dash(__name__)
app.title = "ContextNet in Dash"

SIDEBAR_WIDTH = 280


def select(component_id: str, label: str, **props) -> dmc.Select:
    return dmc.Select(id=component_id, label=label, size="sm", **props)


controls = dmc.Stack(
    gap="sm",
    children=[
        dmc.Title("ContextNet in Dash", order=4),
        select(
            "dataset",
            "Dataset",
            data=[{"value": value, "label": label} for value, label in DATASETS.items()],
            value="aba_drought",
            allowDeselect=False,
        ),
        select("mode", "Compartment mode", data=MODES, value="pie", allowDeselect=False),
        dmc.Divider(label="Expression context", labelPosition="left"),
        select("condition", "Condition", data=[], placeholder="all proteins", clearable=True),
        dmc.Stack(
            gap=4,
            pb="md",  # room for the slider marks
            children=[
                dmc.Text("Threshold", size="sm", fw=500),
                dmc.Slider(
                    id="threshold",
                    min=0,
                    max=3,
                    step=0.25,
                    value=1,
                    marks=[{"value": v, "label": str(v)} for v in range(4)],
                ),
            ],
        ),
        dmc.Switch(id="linkers", label="Keep linkers", checked=True),
        dmc.Divider(label="Overlays", labelPosition="left"),
        select("hints", "Background hints", data=HINTS, value="territories", placeholder="none", clearable=True),
        select("hints-by", "Hints by", data=[], value="compartment", allowDeselect=False),
        select("bubble-by", "Bubbles by", data=[], placeholder="none", clearable=True),
        dmc.Divider(),
        dmc.Text(id="metrics-text", size="sm"),
        dmc.Text(id="selection-text", size="sm", c="dimmed"),
    ],
)

app.layout = dmc.MantineProvider(
    dmc.Flex(
        h="100vh",
        children=[
            dmc.Paper(
                controls,
                w=SIDEBAR_WIDTH,
                p="md",
                radius=0,
                withBorder=True,
                style={"overflowY": "auto", "flexShrink": 0},
            ),
            # The ContextNet container: any element with a size works.
            html.Div(id="cy", style={"flex": 1, "minWidth": 0}),
            dcc.Store(id="net-data"),   # Python -> browser: the network (see SPEC.md)
            dcc.Store(id="metrics"),    # browser -> Python: net.metrics()
            dcc.Store(id="selection"),  # browser -> Python: net.getSelection()
        ],
    )
)


def overlay_keys(data: dict) -> list:
    """Keys the overlays accept: 'compartment' plus the annotation keys (`net.overlayKeys` in the browser)."""
    keys = sorted({key for node in data["nodes"] for key in node.get("annotations", {})})
    return (["compartment"] if data.get("compartments") else []) + keys


@app.callback(
    Output("net-data", "data"),
    Output("condition", "data"),
    Output("condition", "value"),
    Output("hints-by", "data"),
    Output("hints-by", "value"),
    Output("bubble-by", "data"),
    Output("bubble-by", "value"),
    Input("dataset", "value"),
)
def send_dataset(name):
    data = load_dataset(name)
    keys = overlay_keys(data)
    conditions = data.get("expression", {}).get("conditions", [])
    # The name lets the browser tell a new dataset from a re-sent one.
    return {"name": name, "network": data}, conditions, None, keys, keys[0] if keys else None, keys, None


# Browser side: build or update the network, return its metrics.
app.clientside_callback(
    """
    function (data, mode, condition, threshold, linkers, hints, hintsBy, bubbleBy) {
        return window.contextnetDash.update('cy', {
            data, mode, condition, threshold, hints, hintsBy, bubbleBy,
            keepLinkers: !!linkers,
            selectionStore: 'selection',
        });
    }
    """,
    Output("metrics", "data"),
    Input("net-data", "data"),
    Input("mode", "value"),
    Input("condition", "value"),
    Input("threshold", "value"),
    Input("linkers", "checked"),
    Input("hints", "value"),
    Input("hints-by", "value"),
    Input("bubble-by", "value"),
)


@app.callback(Output("metrics-text", "children"), Input("metrics", "data"))
def show_metrics(metrics):
    if not metrics:
        return "Loading…"
    if metrics.get("error"):
        return dmc.Text(metrics["error"], c="red", span=True)
    return (
        f"{metrics['visibleNodes']} nodes, {metrics['visibleEdges']} edges, "
        f"{metrics['edgeCrossings']} edge crossings"
    )


@app.callback(Output("selection-text", "children"), Input("selection", "data"))
def show_selection(selection):
    proteins = (selection or {}).get("proteins", [])
    return f"Selected: {', '.join(proteins)}" if proteins else "Click a node to select it."


if __name__ == "__main__":
    app.run(debug=os.environ.get("DASH_DEBUG") == "1", port=int(os.environ.get("PORT", "8050")))
