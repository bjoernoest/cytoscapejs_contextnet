"""Plotly Dash component for ContextNet (cytoscape-contextnet).

    from dash_contextnet import ContextNet

The browser bundle ``dash_contextnet.min.js`` contains Cytoscape.js, cytoscape-fcose, cytoscape-bubblesets and
ContextNet itself, so nothing else has to be installed or served. Licences: THIRD_PARTY_LICENSES.txt.
"""

from ._version import __version__
from ._imports_ import *  # noqa: F401,F403
from ._imports_ import __all__ as _components

__all__ = list(_components) + ["__version__"]

_js_dist = [
    {
        "relative_package_path": "dash_contextnet.min.js",
        "namespace": "dash_contextnet",
    },
    {
        "relative_package_path": "dash_contextnet.min.js.map",
        "namespace": "dash_contextnet",
        "dynamic": True,
    },
]
_css_dist = []

for _component in _components:
    setattr(locals()[_component], "_js_dist", _js_dist)
    setattr(locals()[_component], "_css_dist", _css_dist)
