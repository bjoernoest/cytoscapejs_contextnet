"""ContextNet in Plotly Dash with the ``dash-contextnet`` component.

    pip install -r requirements.txt
    python app.py

The component ships its own JavaScript (Cytoscape.js, the layout and bubble plugins and ContextNet), so there is
nothing to build or copy. The networks are the case-study datasets in ``datasets/`` of this repository.
"""

import json
import os
from pathlib import Path

import dash_mantine_components as dmc
from dash import Dash, Input, Output, State, callback, ctx, dcc, no_update

from dash_contextnet import ContextNet

ROOT = Path(__file__).resolve().parent.parent.parent

DATASETS = {
    "aba_drought": "ABA and drought signalling (with expression)",
    "aba_core": "Core ABA module, 3 species (expression, 2 evidence layers)",
    "photo_core": "Photorespiration core, 3 species (2 evidence layers)",
    "photorespiration": "Photorespiration",
    "flowering_time": "Flowering time",
}
MODES = ["pie", "clones", "bubbles", "orthogroups", "orthogroup-nodes"]
HINTS = ["territories", "bubbles"]
SIDEBAR_WIDTH = 300


def load_dataset(name: str) -> dict:
    with open(ROOT / "datasets" / f"{name}.json", encoding="utf-8") as handle:
        return json.load(handle)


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
        dmc.MultiSelect(id="layers", label="Evidence layers", data=[], value=[], placeholder="all", size="sm"),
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
        select("max-p", "Maximum p-value", data=["0.05", "0.01", "0.001"], placeholder="no filter", clearable=True),
        dmc.Switch(id="linkers", label="Keep linkers", checked=True),
        dmc.Switch(id="unmeasured", label="Keep unmeasured species", checked=True),
        dmc.Switch(id="incremental", label="Incremental layout", checked=True),
        dmc.Divider(label="Overlays", labelPosition="left"),
        select("hints", "Background hints", data=HINTS, value="territories", placeholder="none", clearable=True),
        select("hints-by", "Hints by", data=["compartment"], value="compartment", allowDeselect=False),
        select("bubble-by", "Bubbles by", data=[], placeholder="none", clearable=True),
        dmc.Divider(),
        dmc.Switch(id="compute-metrics", label="Edge crossings (slow on large networks)", checked=True),
        dmc.Text(id="info-text", size="sm"),
        dmc.Text(id="selection-text", size="sm", c="dimmed"),
        dmc.Text(id="error-text", size="sm", c="red"),
        dmc.Group(
            gap="xs",
            children=[
                dmc.Button("PNG", id="export-png", size="xs", variant="light"),
                dmc.Button("SVG", id="export-svg", size="xs", variant="light"),
            ],
        ),
        dcc.Download(id="download"),
    ],
)

app = Dash(__name__)
app.title = "ContextNet in Dash"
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
            ContextNet(id="net", style={"flex": 1, "minWidth": 0, "height": "100%"}),
        ],
    )
)


@callback(
    Output("net", "data"),
    Output("condition", "value"),
    Output("bubble-by", "value"),
    Output("hints-by", "value"),
    Output("layers", "value"),
    Input("dataset", "value"),
)
def send_dataset(name):
    # Reset the controls that depend on the dataset in the same update, so the component never sees an old key.
    return load_dataset(name), None, None, "compartment", []


@callback(
    Output("condition", "data"),
    Output("hints-by", "data"),
    Output("bubble-by", "data"),
    Output("layers", "data"),
    Input("net", "network_info"),
)
def offer_choices(info):
    """The component reports what the network offers (conditions, overlay keys, layers)."""
    if not info:
        return no_update, no_update, no_update, no_update
    keys = info["overlayKeys"] or ["compartment"]
    return info["conditions"], keys, keys, info["layers"]


@callback(Output("net", "compartment_mode"), Input("mode", "value"))
def set_mode(mode):
    return mode


@callback(Output("net", "edge_layers"), Input("layers", "value"))
def set_layers(layers):
    return layers or None


@callback(
    Output("net", "context"),
    Input("condition", "value"),
    Input("threshold", "value"),
    Input("max-p", "value"),
    Input("linkers", "checked"),
    Input("unmeasured", "checked"),
)
def set_context(condition, threshold, max_p, linkers, unmeasured):
    if not condition:
        return None
    context = {
        "condition": condition,
        "threshold": threshold,
        "keepLinkers": bool(linkers),
        "unmeasured": "keep" if unmeasured else "inactive",
    }
    if max_p:
        context["maxP"] = float(max_p)
    return context


@callback(Output("net", "layout"), Input("incremental", "checked"))
def set_layout(incremental):
    return {"incremental": bool(incremental)}


@callback(Output("net", "hints"), Input("hints", "value"), Input("hints-by", "value"))
def set_hints(style, by):
    return {"style": style, "by": by or "compartment"} if style else None


@callback(Output("net", "bubble_by"), Input("bubble-by", "value"))
def set_bubbles(key):
    return key


@callback(Output("net", "compute_metrics"), Input("compute-metrics", "checked"))
def set_metrics(on):
    return bool(on)


@callback(
    Output("info-text", "children"),
    Input("net", "network_info"),
    Input("net", "metrics"),
    State("net", "compute_metrics"),
)
def show_info(info, metrics, metrics_on):
    if not info:
        return "Loading…"
    text = f"{info['visible']['nodes']} nodes, {info['visible']['edges']} edges shown"
    if info.get("context"):
        stats = info["context"]
        text += f"; {stats['activeNodes']} active, {stats['linkerNodes']} linkers"
    if metrics_on and metrics:
        text += f"; {metrics['edgeCrossings']} edge crossings"
    return text


@callback(Output("selection-text", "children"), Input("net", "selection"))
def show_selection(selection):
    proteins = (selection or {}).get("proteins", [])
    return f"Selected: {', '.join(proteins)}" if proteins else "Click a node to select it."


@callback(Output("error-text", "children"), Input("net", "error"))
def show_error(error):
    return error or ""


@callback(
    Output("net", "export_request"),
    Input("export-png", "n_clicks"),
    Input("export-svg", "n_clicks"),
    prevent_initial_call=True,
)
def request_export(_png, _svg):
    fmt = "svg" if ctx.triggered_id == "export-svg" else "png"
    return {"format": fmt, "filename": f"contextnet.{fmt}", "options": {"scale": 2}}


@callback(Output("download", "data"), Input("net", "export_result"), prevent_initial_call=True)
def download(result):
    # export_result has the keys dcc.Download expects (content, filename, base64, type).
    return result


if __name__ == "__main__":
    app.run(debug=os.environ.get("DASH_DEBUG") == "1", port=int(os.environ.get("PORT", "8050")))
