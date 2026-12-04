# AUTO GENERATED FILE - DO NOT EDIT

import typing  # noqa: F401
from typing_extensions import TypedDict, NotRequired, Literal # noqa: F401
from dash.development.base_component import Component, _explicitize_args
try:
    from dash.types import NumberType  # noqa: F401
except ImportError:
    # Backwards compatibility for dash<=4.1.0
    if typing.TYPE_CHECKING:
        raise
    NumberType = typing.Union[  # noqa: F401
        typing.SupportsFloat, typing.SupportsInt, typing.SupportsComplex
    ]

ComponentSingleType = typing.Union[str, int, float, Component, None]
ComponentType = typing.Union[
    ComponentSingleType,
    typing.Sequence[ComponentSingleType],
]


class ContextNet(Component):
    """A ContextNet component.
ContextNet: multi-compartment, condition-aware network views (Cytoscape.js) as a Dash component.

Input props map to the ContextNet JavaScript API (keys inside the dict props use its camelCase names):
`data` -> setData, `compartment_mode` -> setCompartmentMode, `context` -> contextualize / clearContext,
`layout` -> layout, `edge_layers` -> setEdgeLayers, `edge_view` -> setEdgeView, `bubble_by` -> setBubbleBy,
`hints` -> setCompartmentHints, `semantic_zoom` -> setSemanticZoom. After every change that moves nodes
(data, mode, layers, edge view, context, layout) the layout runs again.

Output props: `selection`, `last_event`, `network_info`, `error`, and with `compute_metrics=True` also
`metrics`. Exports: set `export_request`; the file arrives in `export_result` in the format of
`dcc.Download`, and `export_request` is reset to None.

Keyword arguments:

- id (string; optional):
    The ID used to identify this component in Dash callbacks.

- bubble_avoid (boolean | a value equal to: 'auto'; optional):
    Route bubble outlines around non-members: True, False or 'auto'
    (default: on up to 200 shown nodes).

- bubble_by (string; optional):
    Overlay key for bubble outlines: 'compartment' or an annotation
    key. None removes the bubbles.

- bubble_min_species (number; optional):
    Only draw bubbles for values shared by at least this many species.
    Default 1.

- className (string; optional):
    CSS class of the container.

- compartment_mode (a value equal to: 'pie', 'clones', 'bubbles', 'orthogroups', 'orthogroup-nodes'; optional):
    How compartments are drawn.

- compute_metrics (boolean; optional):
    Compute `metrics` after every layout. Off by default: edge
    crossings are slow on large networks.

- context (dict; optional):
    Expression context (ContextNet `ContextOptions`): `condition`,
    `threshold`, and optionally `direction` ('both' | 'up' | 'down'),
    `maxP`, `unmeasured` ('inactive' | 'keep'), `keepLinkers`,
    `minActiveNeighbors`, `minEdgeWeight`, `hideIsolated`, `display`
    ('hide' | 'dim'). None (or no `condition`) shows the full network.

- cytoscape_options (dict; optional):
    Extra options of the Cytoscape core (e.g. `minZoom`,
    `wheelSensitivity`). Read once, when the network is created.

- data (dict; optional):
    The network (ContextNet `NetworkData`): `nodes`, `edges` and
    optionally `compartments`, `species`, `speciesGroups`,
    `orthogroups` and `expression`. See
    https://gitlab.com/bjoernoest/cytoscapejs_contextnet/-/blob/main/docs/MANUAL.md.

- edge_layers (list of strings; optional):
    Evidence layers (`EdgeInput.layer`) to show and analyse. None or
    [] = all layers.

- edge_view (dict; optional):
    Edge view of the 'orthogroup-nodes' mode (ContextNet
    `EdgeViewOptions`): `style` ('split' | 'merged') and `filter`.

- error (string; optional):
    Output: error messages of the last update (e.g. an unknown overlay
    key), or None.

- export_request (dict; optional):
    Request an export: `{'format': 'png' | 'svg', 'filename': ...,
    'options': {...}}` (`options`: ContextNet `ExportOptions`, e.g.
    `scale`, `background`, `legend`). Reset to None once the export is
    done.

- export_result (dict; optional):
    Output: the exported file as `{'content', 'filename', 'base64',
    'type', 'request'}`, ready for `dcc.Download` (PNG base64-encoded,
    SVG as text).

- hints (boolean | string | dict; optional):
    Background hints: 'territories', 'bubbles', True (bubbles by
    compartment), a ContextNet `CompartmentHintOptions` dict (`style`,
    `by`, `minFraction`, `opacity`, `bandwidth`, `labels`), or None.

- keyboard (boolean; optional):
    Keyboard navigation of the network (arrow keys, Enter, Escape).
    Default True.

- last_event (dict; optional):
    Output: the last ContextNet event as `{'type': ..., 'time': ...,
    **payload}`. Types: 'data', 'mode', 'context' (with `stats`),
    'layout', 'overlay', 'edgeview', 'layers', 'select', 'expand',
    'collapse', and 'tap' (with `id` and `info`, ContextNet `info()`
    of the tapped node or edge).

- layout (dict; optional):
    Layout options (ContextNet `LayoutOptions`): `algorithm` ('fcose'
    | 'anchored'), `anchored`, `scope`, `cache`, `fit`, `fcose`,
    `incremental`. Used whenever the layout runs; changing it runs the
    layout again.

- metrics (dict; optional):
    Output: ContextNet `metrics()` of what is shown (with
    `compute_metrics=True`).

- network_info (dict; optional):
    Output: what the network offers and shows: `mode`, `conditions`,
    `metric`, `overlayKeys`, `annotationKeys`, `layers`,
    `shownLayers`, `units`, `warnings`, `context` (stats or None),
    `visible` (`nodes`, `edges`).

- overlay_click (boolean; optional):
    Clicking a territory or bubble selects its members. Default True.

- selection (dict; optional):
    The selection: `{'proteins': [...], 'nodeIds': [...], 'source':
    ...}`. Written on every change in the browser (`source` 'click',
    'keyboard', 'search' or 'api'); set it from Python to select
    proteins or nodes.

    `selection` is a dict with keys:

    - proteins (list of strings; optional)

    - nodeIds (list of strings; optional)

    - source (string; optional)

- semantic_zoom (boolean | dict; optional):
    Semantic zoom for the 'orthogroup-nodes' mode: True, a dict
    (`zoom`, `maxMembers`) or None.

- stylesheet (list of dicts; optional):
    Extra Cytoscape styles appended to the ContextNet stylesheet. Read
    once, when the network is created."""
    _children_props: typing.List[str] = []
    _base_nodes = ['children']
    _namespace = 'dash_contextnet'
    _type = 'ContextNet'
    Selection = TypedDict(
        "Selection",
            {
            "proteins": NotRequired[typing.Sequence[str]],
            "nodeIds": NotRequired[typing.Sequence[str]],
            "source": NotRequired[str]
        }
    )


    def __init__(
        self,
        id: typing.Optional[typing.Union[str, dict]] = None,
        className: typing.Optional[str] = None,
        style: typing.Optional[typing.Any] = None,
        data: typing.Optional[dict] = None,
        compartment_mode: typing.Optional[Literal["pie", "clones", "bubbles", "orthogroups", "orthogroup-nodes"]] = None,
        context: typing.Optional[dict] = None,
        layout: typing.Optional[dict] = None,
        edge_layers: typing.Optional[typing.Sequence[str]] = None,
        edge_view: typing.Optional[dict] = None,
        bubble_by: typing.Optional[str] = None,
        bubble_min_species: typing.Optional[NumberType] = None,
        bubble_avoid: typing.Optional[typing.Union[bool, Literal["auto"]]] = None,
        hints: typing.Optional[typing.Union[bool, str, dict]] = None,
        semantic_zoom: typing.Optional[typing.Union[bool, dict]] = None,
        keyboard: typing.Optional[bool] = None,
        overlay_click: typing.Optional[bool] = None,
        stylesheet: typing.Optional[typing.Sequence[dict]] = None,
        cytoscape_options: typing.Optional[dict] = None,
        selection: typing.Optional["Selection"] = None,
        compute_metrics: typing.Optional[bool] = None,
        metrics: typing.Optional[dict] = None,
        last_event: typing.Optional[dict] = None,
        network_info: typing.Optional[dict] = None,
        error: typing.Optional[str] = None,
        export_request: typing.Optional[dict] = None,
        export_result: typing.Optional[dict] = None,
        **kwargs
    ):
        self._prop_names = ['id', 'bubble_avoid', 'bubble_by', 'bubble_min_species', 'className', 'compartment_mode', 'compute_metrics', 'context', 'cytoscape_options', 'data', 'edge_layers', 'edge_view', 'error', 'export_request', 'export_result', 'hints', 'keyboard', 'last_event', 'layout', 'metrics', 'network_info', 'overlay_click', 'selection', 'semantic_zoom', 'style', 'stylesheet']
        self._valid_wildcard_attributes =            []
        self.available_properties = ['id', 'bubble_avoid', 'bubble_by', 'bubble_min_species', 'className', 'compartment_mode', 'compute_metrics', 'context', 'cytoscape_options', 'data', 'edge_layers', 'edge_view', 'error', 'export_request', 'export_result', 'hints', 'keyboard', 'last_event', 'layout', 'metrics', 'network_info', 'overlay_click', 'selection', 'semantic_zoom', 'style', 'stylesheet']
        self.available_wildcard_properties =            []
        _explicit_args = kwargs.pop('_explicit_args')
        _locals = locals()
        _locals.update(kwargs)  # For wildcard attrs and excess named props
        args = {k: _locals[k] for k in _explicit_args}

        super(ContextNet, self).__init__(**args)

setattr(ContextNet, "__init__", _explicitize_args(ContextNet.__init__))
