# dash-contextnet

A [Plotly Dash](https://dash.plotly.com/) component for [ContextNet](https://github.com/bjoernoest/cytoscapejs_contextnet) (`cytoscape-contextnet`), a Cytoscape.js extension for biological interaction networks: proteins in several (sub)cellular compartments, expression-driven sub-networks, orthogroups across species, and evidence layers.

```bash
pip install dash-contextnet
```

The package ships one JavaScript bundle with Cytoscape.js, cytoscape-fcose, cytoscape-bubblesets and ContextNet, so nothing else needs to be installed, built or copied into `assets/`. Python ≥ 3.10 and Dash ≥ 2.9 (tested with 2.9.3 and 4.5.2, React 16, 18 and 19).

Live demo of the JavaScript library: <https://bjoernoest.github.io/cytoscapejs_contextnet/>

<img src="https://raw.githubusercontent.com/bjoernoest/cytoscapejs_contextnet/main/docs/images/mode-bubbles.webp" alt="A ContextNet network in bubbles mode" width="560">

<sub>What the component draws: proteins of three species, with each compartment outlined (<code>compartment_mode='bubbles'</code>).</sub>

## Minimal app

```python
from dash import Dash, Input, Output, dcc, html
from dash_contextnet import ContextNet

network = {
    "compartments": [{"id": "cytosol"}, {"id": "nucleus"}],
    "nodes": [
        {"id": "ABI1", "compartments": ["cytosol", "nucleus"]},
        {"id": "SnRK2.6", "compartments": ["cytosol"]},
        {"id": "ABF2", "compartments": ["nucleus"]},
    ],
    "edges": [{"source": "ABI1", "target": "SnRK2.6"}, {"source": "SnRK2.6", "target": "ABF2"}],
    "expression": {
        "metric": "log2fc",
        "values": {"ABI1": {"ABA": 2.1}, "SnRK2.6": {"ABA": 0.2}, "ABF2": {"ABA": 1.6}},
    },
}

app = Dash(__name__)
app.layout = html.Div([
    dcc.Dropdown(["pie", "clones", "bubbles"], "pie", id="mode", clearable=False),
    dcc.Checklist(["ABA"], [], id="condition"),
    ContextNet(id="net", data=network, style={"height": "500px"}),
    html.Pre(id="selected"),
])


@app.callback(Output("net", "compartment_mode"), Input("mode", "value"))
def set_mode(mode):
    return mode


@app.callback(Output("net", "context"), Input("condition", "value"))
def set_context(conditions):
    # Proteins with |log2FC| >= 1 under ABA, plus linkers between them.
    return {"condition": "ABA", "threshold": 1, "keepLinkers": True} if conditions else None


@app.callback(Output("selected", "children"), Input("net", "selection"))
def show_selection(selection):
    return ", ".join((selection or {}).get("proteins", [])) or "Click a node."


if __name__ == "__main__":
    app.run(debug=True)
```

A complete app with every control (datasets, modes, context with p-value filter, evidence layers, background territories, bubbles, metrics, PNG/SVG export) is in [`examples/dash/`](https://github.com/bjoernoest/cytoscapejs_contextnet/tree/main/examples/dash) of the repository.

## Props

The input props follow the ContextNet JavaScript API ([manual](https://github.com/bjoernoest/cytoscapejs_contextnet/blob/main/docs/MANUAL.md)). Keys *inside* dict props keep the camelCase names of that API (`keepLinkers`, `maxP`), so the manual applies as written.

| Prop | ContextNet call | Value |
| --- | --- | --- |
| `data` | `setData` | `NetworkData`: `nodes`, `edges`, optional `compartments`, `species`, `speciesGroups`, `orthogroups`, `expression` |
| `compartment_mode` | `setCompartmentMode` | `'pie'` (default), `'clones'`, `'bubbles'`, `'orthogroups'`, `'orthogroup-nodes'` |
| `context` | `contextualize` / `clearContext` | `ContextOptions`: `condition`, `threshold`, `direction`, `maxP`, `unmeasured`, `keepLinkers`, `minActiveNeighbors`, `minEdgeWeight`, `hideIsolated`, `display`; `None` = whole network |
| `layout` | `layout` | `LayoutOptions`: `algorithm` (`'fcose'`, `'anchored'`), `anchored`, `scope`, `cache`, `fit`, `fcose`, `incremental`, `seed`, `tries`, `avoidOverlap` |
| `edge_layers` | `setEdgeLayers` | list of `EdgeInput.layer` values; `None` or `[]` = all |
| `edge_view` | `setEdgeView` | `EdgeViewOptions`: `style` (`'split'`, `'merged'`), `filter` (orthogroup-nodes mode); `None` = merged for 2 or 3 species or groups |
| `bubble_by`, `bubble_min_species`, `bubble_avoid` | `setBubbleBy(key, {minSpecies, avoid})` | `'compartment'` or an annotation key; `None` = no bubbles |
| `hints` | `setCompartmentHints` | `'territories'`, `'bubbles'`, `True`, a `CompartmentHintOptions` dict, or `None` |
| `semantic_zoom` | `setSemanticZoom` | `True`, `{'zoom', 'maxMembers'}` or `None` |
| `keyboard`, `overlay_click` | `enableKeyboard`, `enableOverlayClick` | default `True` |
| `stylesheet`, `cytoscape_options` | constructor | extra Cytoscape styles / core options, read once |
| `style`, `className` | | of the container; it needs a height (default 600px) |

Whenever data, mode, edge layers, edge view, context or layout options change, the layout runs again (with the `layout` options; `{'incremental': True}` keeps nodes close to where they were). Updates never overlap: changes that arrive during a layout are applied after it.

Output props, written by the component:

| Prop | Content |
| --- | --- |
| `selection` | `{'proteins': [...], 'nodeIds': [...], 'source': 'click' \| 'keyboard' \| 'search' \| 'api'}` on every change. Also an input: set it from Python to select proteins or nodes. |
| `network_info` | `mode`, `conditions`, `metric`, `overlayKeys`, `annotationKeys`, `layers`, `shownLayers`, `units`, `warnings`, `context` (the context statistics or `None`), `visible` (`nodes`, `edges`). Use it to fill dropdowns. |
| `metrics` | `net.metrics()` after every layout, only with `compute_metrics=True` (edge crossings are slow on large networks). |
| `last_event` | The last ContextNet event, `{'type', 'time', ...payload}`: `data`, `mode`, `context` (with `stats`), `layout`, `overlay`, `edgeview`, `layers`, `select`, `expand`, `collapse`, and `tap` (with `id` and `info`, the `info()` of the tapped node or edge). |
| `error` | Messages of the last update that failed (e.g. an unknown overlay key), else `None`. The rest of the update is still applied. |

### Export

Set `export_request` to `{'format': 'png' or 'svg', 'filename': ..., 'options': {...}}` (`options` are ContextNet `ExportOptions`: `scale`, `padding`, `background`, `labels`, `legend`, `fontSize`, `title`, `description`). The component calls `exportPng` / `exportSvg`, writes the file to `export_result` and resets `export_request` to `None`. `export_result` has the keys of `dcc.Download` (`content`, `filename`, `base64`, `type`, plus the `request`), so it can be passed straight on:

```python
@app.callback(Output("net", "export_request"), Input("png", "n_clicks"), prevent_initial_call=True)
def export(_):
    return {"format": "png", "filename": "network.png", "options": {"scale": 3}}


@app.callback(Output("download", "data"), Input("net", "export_result"), prevent_initial_call=True)
def download(result):
    return result  # dcc.Download(id="download") in the layout
```

## Notes

- Do not put `dash-cytoscape` and this component on the same page expecting them to share a graph: each bundles its own Cytoscape.js, and ContextNet builds and owns its elements.
- Large networks: ContextNet handles a few thousand nodes; keep `compute_metrics` off and prefer `context` over sending a smaller `data`.

## Development

The component lives in `python/dash_contextnet/` of the ContextNet repository. Building needs Node ≥ 20.19 and a Python environment with `ci/requirements-build.txt` (Dash is pinned there, because the generated `dash_contextnet/ContextNet.py` depends on the generator's version). The scripts in `ci/` are what CI runs:

```bash
pip install -r ci/requirements-build.txt
ci/build.sh     # library, webpack bundle, generated Python class, wheel + sdist in dist/, twine check
ci/test.sh      # installs dist/*.whl[test] and runs the tests against it (DASH_VERSION=2.9.3 for the oldest Dash)
```

`ci/build.sh` fails when the committed generated files (`ContextNet.py`, `_imports_.py`, `metadata.json`, `THIRD_PARTY_LICENSES.txt`) differ from what the build produces; commit them after changing the component. The bundle build writes `THIRD_PARTY_LICENSES.txt` from the modules that end up in the bundle and fails if one of them has a licence other than MIT, ISC, BSD or Apache-2.0.

For quick iterations: `npm run build:js -- --mode development` (seconds instead of about a minute), `pip install -e ".[test]"`, `pytest`.

## Licence

MIT. The bundled libraries (Cytoscape.js, cytoscape-fcose, cose-base, layout-base, cytoscape-bubblesets, cytoscape-layers, bubblesets-js, lodash.throttle, prop-types) are MIT-licensed; their notices are in `dash_contextnet/THIRD_PARTY_LICENSES.txt`, which is included in the wheel and the sdist.
