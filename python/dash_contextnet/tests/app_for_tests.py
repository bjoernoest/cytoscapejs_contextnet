"""Small Dash app driven by the browser tests: python app_for_tests.py PORT."""

import json
import os
import sys

from dash import Dash, Input, Output, State, dcc, html

from dash_contextnet import ContextNet

NETWORK = {
    "compartments": [{"id": "cytosol"}, {"id": "nucleus"}],
    "nodes": [
        {"id": "A", "compartments": ["cytosol"], "annotations": {"pathway": "p1"}},
        {"id": "B", "compartments": ["cytosol", "nucleus"], "annotations": {"pathway": "p1"}},
        {"id": "C", "compartments": ["nucleus"], "annotations": {"pathway": "p2"}},
        {"id": "D", "compartments": ["nucleus"]},
    ],
    "edges": [
        {"source": "A", "target": "B"},
        {"source": "B", "target": "C"},
        {"source": "C", "target": "D"},
    ],
    "expression": {"metric": "log2fc", "values": {"A": {"c1": 2.0}, "B": {"c1": 0.1}, "C": {"c1": 1.5}}},
}

app = Dash(__name__)
app.layout = html.Div(
    [
        dcc.RadioItems(["pie", "clones", "bubbles"], "pie", id="mode", inline=True),
        dcc.RadioItems(["none", "c1"], "none", id="condition", inline=True),
        dcc.RadioItems(["none", "pathway", "nope"], "none", id="bubbles", inline=True),
        html.Button("select C", id="select-c"),
        html.Button("export png", id="export-png"),
        html.Button("export svg", id="export-svg"),
        ContextNet(id="net", data=NETWORK, compute_metrics=True, style={"width": "600px", "height": "400px"}),
        *[html.Pre(id=f"out-{name}") for name in ("selection", "info", "metrics", "error", "export", "event")],
    ]
)


@app.callback(Output("net", "compartment_mode"), Input("mode", "value"))
def mode(value):
    return value


@app.callback(Output("net", "context"), Input("condition", "value"))
def context(value):
    return None if value == "none" else {"condition": value, "threshold": 1}


@app.callback(Output("net", "bubble_by"), Input("bubbles", "value"))
def bubbles(value):
    return None if value == "none" else value


@app.callback(Output("net", "selection"), Input("select-c", "n_clicks"), prevent_initial_call=True)
def select_c(_):
    return {"proteins": ["C"]}


@app.callback(
    Output("net", "export_request"),
    Input("export-png", "n_clicks"),
    Input("export-svg", "n_clicks"),
    prevent_initial_call=True,
)
def export(png, svg):
    from dash import ctx

    return {"format": "svg" if ctx.triggered_id == "export-svg" else "png", "options": {"scale": 1}}


def dump(value):
    return json.dumps(value, sort_keys=True)


for name, prop in [
    ("selection", "selection"),
    ("info", "network_info"),
    ("metrics", "metrics"),
    ("error", "error"),
    ("event", "last_event"),
]:
    app.callback(Output(f"out-{name}", "children"), Input("net", prop))(dump)


@app.callback(Output("out-export", "children"), Input("net", "export_result"), State("net", "export_request"))
def export_result(result, request):
    if not result:
        return "null"
    return dump(
        {
            "type": result["type"],
            "base64": result["base64"],
            "filename": result["filename"],
            "head": result["content"][:12],
            "length": len(result["content"]),
            "request_after": request,
        }
    )


if __name__ == "__main__":
    # DASH_DEBUG=1: Dash dev tools validate every prop the component writes against its prop types.
    app.run(
        port=int(sys.argv[1]),
        debug=os.environ.get("DASH_DEBUG") == "1",
        use_reloader=False,
        dev_tools_hot_reload=False,
    )
