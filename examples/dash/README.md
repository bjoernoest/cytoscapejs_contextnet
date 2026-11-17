# ContextNet in Plotly Dash

A Dash app that uses `cytoscape-contextnet` without a custom Dash component: the browser bundle is served from `assets/` and driven by a clientside callback.

## Run

In the repository root, build the bundle once:

```bash
npm install && npm run build
```

Then, in this folder:

```bash
python -m venv .venv && .venv/bin/pip install -r requirements.txt
```

```bash
.venv/bin/python app.py
```

Open <http://localhost:8050>. Set `DASH_DEBUG=1` for Dash's debug mode and `PORT` for another port. The controls use [Dash Mantine Components](https://www.dash-mantine-components.com/); ContextNet itself only needs the `html.Div` container. Tested with Dash 4.3 and Dash Mantine Components 2.8 on Python 3.8.

## How it works

| File | Role |
| --- | --- |
| `app.py` | Layout, data loading, and the Python callbacks that show metrics and the selection. At start-up it copies the browser bundles into `assets/`. |
| `assets/90-contextnet-dash.js` | Creates the Cytoscape instance and the ContextNet controller, applies the controls, returns `net.metrics()`. |

- **Load order.** Dash loads `assets/*.js` alphabetically, so the copied files carry numeric prefixes: Cytoscape, then fcose (with `layout-base` and `cose-base`), then bubblesets (with `bubblesets-js` and `cytoscape-layers`), then ContextNet. Each plugin registers itself when it finds `window.cytoscape`.
- **File name.** The build emits `cytoscape-contextnet.umd.cjs`; Dash only serves `.js`, so it is copied as `30-cytoscape-contextnet.js`.
- **Python → browser.** A server callback puts the network (the format in [SPEC.md](../../SPEC.md)) into `dcc.Store(id="net-data")`. The clientside callback takes it and the control values as inputs.
- **Browser → Python.** The clientside callback returns `net.metrics()` into `dcc.Store(id="metrics")`; the `select` event is pushed into `dcc.Store(id="selection")` with `dash_clientside.set_props`. Ordinary Python callbacks read both.
- **Overlays.** "Background hints" calls `net.setCompartmentHints({ style, by })` (soft territories or bubbles behind the network) and "Bubbles by" calls `net.setBubbleBy(key)`, as in the main demo. They are separate from the compartment mode `bubbles`, which draws one outlined bubble path per compartment.
- **More controls.** `window.contextnetDash.get('cy')` returns the ContextNet controller, so further clientside callbacks can call any method (`setBubbleBy`, `setEdgeView`, `exportPng`, …).

Do not combine this with `dash-cytoscape`: it bundles its own Cytoscape and manages the elements itself, while ContextNet builds and owns them.

## Using it in your own app

Copy the seven bundles listed in `VENDOR` in `app.py` and `assets/90-contextnet-dash.js` into your app's `assets/` folder, add an `html.Div` with a fixed height as the container, and register the clientside callback from `app.py`. If you only use `pie` or `clones` mode you can leave out the three bubblesets files.
