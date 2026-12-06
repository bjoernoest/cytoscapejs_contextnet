# ContextNet in Plotly Dash

A Dash app built on the [`dash-contextnet`](../../python/dash_contextnet) component: pick a case-study network, switch the compartment mode, set an expression context (threshold, p-value filter, linkers, unmeasured species), choose evidence layers, background territories and bubbles, read the selection and edge crossings, and export PNG or SVG.

## Run

```bash
python -m venv .venv && .venv/bin/pip install -r requirements.txt
```

```bash
.venv/bin/python app.py
```

Open <http://localhost:8050>. Set `DASH_DEBUG=1` for Dash's debug mode and `PORT` for another port. The networks are read from [`datasets/`](../../datasets) of this repository, so run it from a checkout.

`dash-contextnet` comes from [PyPI](https://pypi.org/project/dash-contextnet/) with the requirements. To try local changes to the component, install a wheel built in [`python/dash_contextnet`](../../python/dash_contextnet) instead.

The controls use [Dash Mantine Components](https://www.dash-mantine-components.com/) 2.x; the component itself only needs Dash.

## How it works

All of ContextNet lives in one component, `ContextNet(id="net")`. Ordinary callbacks set its props and read its outputs:

| Control | Prop |
| --- | --- |
| Dataset | `data` (the JSON from `datasets/`); the same callback resets the condition, bubbles and layers so the component never sees a key of the previous network |
| Compartment mode | `compartment_mode` |
| Evidence layers | `edge_layers` |
| Condition, threshold, maximum p-value, keep linkers, keep unmeasured species | `context` = `{'condition', 'threshold', 'maxP', 'keepLinkers', 'unmeasured'}` |
| Incremental layout | `layout` = `{'incremental': True}` |
| Background hints, hints by | `hints` = `{'style', 'by'}` |
| Bubbles by | `bubble_by` |
| Edge crossings | `compute_metrics` |
| PNG / SVG | `export_request`; `export_result` goes straight into `dcc.Download` |

The choices offered in the dropdowns (conditions, overlay keys, layers) come from the component's `network_info` output, and the text below the controls from `network_info`, `metrics`, `selection` and `error`.

Do not combine this with `dash-cytoscape` on one graph: each bundles its own Cytoscape.js, and ContextNet builds and owns its elements.
