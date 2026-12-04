import React, { useEffect, useRef } from 'react';
import PropTypes from 'prop-types';
import Controller from '../controller';

/**
 * ContextNet: multi-compartment, condition-aware network views (Cytoscape.js) as a Dash component.
 *
 * Input props map to the ContextNet JavaScript API (keys inside the dict props use its camelCase names):
 * `data` -> setData, `compartment_mode` -> setCompartmentMode, `context` -> contextualize / clearContext,
 * `layout` -> layout, `edge_layers` -> setEdgeLayers, `edge_view` -> setEdgeView, `bubble_by` -> setBubbleBy,
 * `hints` -> setCompartmentHints, `semantic_zoom` -> setSemanticZoom. After every change that moves nodes
 * (data, mode, layers, edge view, context, layout) the layout runs again.
 *
 * Output props: `selection`, `last_event`, `network_info`, `error`, and with `compute_metrics=True` also
 * `metrics`. Exports: set `export_request`; the file arrives in `export_result` in the format of
 * `dcc.Download`, and `export_request` is reset to None.
 */
export default function ContextNet({ id, className, style = { width: '100%', height: '600px' }, setProps, ...rest }) {
  const container = useRef(null);
  const controller = useRef(null);
  const latestSetProps = useRef(setProps);
  latestSetProps.current = setProps;

  useEffect(() => {
    controller.current = new Controller(container.current, (values) => {
      if (latestSetProps.current) latestSetProps.current(values);
    });
    return () => {
      controller.current.destroy();
      controller.current = null;
    };
  }, []);

  useEffect(() => {
    if (controller.current) controller.current.update(rest);
  });

  return React.createElement('div', { id, className, style, ref: container });
}

ContextNet.propTypes = {
  /** The ID used to identify this component in Dash callbacks. */
  id: PropTypes.string,

  /** CSS class of the container. */
  className: PropTypes.string,

  /** CSS style of the container. It needs a height. Default: width 100%, height 600px. */
  style: PropTypes.object,

  /**
   * The network (ContextNet `NetworkData`): `nodes`, `edges` and optionally `compartments`, `species`,
   * `speciesGroups`, `orthogroups` and `expression`. See https://gitlab.com/bjoernoest/cytoscapejs_contextnet/-/blob/main/docs/MANUAL.md
   */
  data: PropTypes.object,

  /** How compartments are drawn. */
  compartment_mode: PropTypes.oneOf(['pie', 'clones', 'bubbles', 'orthogroups', 'orthogroup-nodes']),

  /**
   * Expression context (ContextNet `ContextOptions`): `condition`, `threshold`, and optionally `direction`
   * ('both' | 'up' | 'down'), `maxP`, `unmeasured` ('inactive' | 'keep'), `keepLinkers`, `minActiveNeighbors`,
   * `minEdgeWeight`, `hideIsolated`, `display` ('hide' | 'dim'). None (or no `condition`) shows the full network.
   */
  context: PropTypes.object,

  /**
   * Layout options (ContextNet `LayoutOptions`): `algorithm` ('fcose' | 'anchored'), `anchored`, `scope`,
   * `cache`, `fit`, `fcose`, `incremental`. Used whenever the layout runs; changing it runs the layout again.
   */
  layout: PropTypes.object,

  /** Evidence layers (`EdgeInput.layer`) to show and analyse. None or [] = all layers. */
  edge_layers: PropTypes.arrayOf(PropTypes.string),

  /** Edge view of the 'orthogroup-nodes' mode (ContextNet `EdgeViewOptions`): `style` ('split' | 'merged') and `filter`. */
  edge_view: PropTypes.object,

  /** Overlay key for bubble outlines: 'compartment' or an annotation key. None removes the bubbles. */
  bubble_by: PropTypes.string,

  /** Only draw bubbles for values shared by at least this many species. Default 1. */
  bubble_min_species: PropTypes.number,

  /** Route bubble outlines around non-members: True, False or 'auto' (default: on up to 200 shown nodes). */
  bubble_avoid: PropTypes.oneOfType([PropTypes.bool, PropTypes.oneOf(['auto'])]),

  /**
   * Background hints: 'territories', 'bubbles', True (bubbles by compartment), a ContextNet
   * `CompartmentHintOptions` dict (`style`, `by`, `minFraction`, `opacity`, `bandwidth`, `labels`), or None.
   */
  hints: PropTypes.oneOfType([PropTypes.bool, PropTypes.string, PropTypes.object]),

  /** Semantic zoom for the 'orthogroup-nodes' mode: True, a dict (`zoom`, `maxMembers`) or None. */
  semantic_zoom: PropTypes.oneOfType([PropTypes.bool, PropTypes.object]),

  /** Keyboard navigation of the network (arrow keys, Enter, Escape). Default True. */
  keyboard: PropTypes.bool,

  /** Clicking a territory or bubble selects its members. Default True. */
  overlay_click: PropTypes.bool,

  /** Extra Cytoscape styles appended to the ContextNet stylesheet. Read once, when the network is created. */
  stylesheet: PropTypes.arrayOf(PropTypes.object),

  /** Extra options of the Cytoscape core (e.g. `minZoom`, `wheelSensitivity`). Read once, when the network is created. */
  cytoscape_options: PropTypes.object,

  /**
   * The selection: `{'proteins': [...], 'nodeIds': [...], 'source': ...}`. Written on every change in the
   * browser (`source` 'click', 'keyboard', 'search' or 'api'); set it from Python to select proteins or nodes.
   */
  selection: PropTypes.shape({
    proteins: PropTypes.arrayOf(PropTypes.string),
    nodeIds: PropTypes.arrayOf(PropTypes.string),
    source: PropTypes.string,
  }),

  /** Compute `metrics` after every layout. Off by default: edge crossings are slow on large networks. */
  compute_metrics: PropTypes.bool,

  /** Output: ContextNet `metrics()` of what is shown (with `compute_metrics=True`). */
  metrics: PropTypes.object,

  /**
   * Output: the last ContextNet event as `{'type': ..., 'time': ..., **payload}`. Types: 'data', 'mode',
   * 'context' (with `stats`), 'layout', 'overlay', 'edgeview', 'layers', 'select', 'expand', 'collapse', and
   * 'tap' (with `id` and `info`, ContextNet `info()` of the tapped node or edge).
   */
  last_event: PropTypes.object,

  /**
   * Output: what the network offers and shows: `mode`, `conditions`, `metric`, `overlayKeys`, `annotationKeys`,
   * `layers`, `shownLayers`, `units`, `warnings`, `context` (stats or None), `visible` (`nodes`, `edges`).
   */
  network_info: PropTypes.object,

  /** Output: error messages of the last update (e.g. an unknown overlay key), or None. */
  error: PropTypes.string,

  /**
   * Request an export: `{'format': 'png' | 'svg', 'filename': ..., 'options': {...}}` (`options`: ContextNet
   * `ExportOptions`, e.g. `scale`, `background`, `legend`). Reset to None once the export is done.
   */
  export_request: PropTypes.object,

  /**
   * Output: the exported file as `{'content', 'filename', 'base64', 'type', 'request'}`, ready for
   * `dcc.Download` (PNG base64-encoded, SVG as text).
   */
  export_result: PropTypes.object,

  /** Dash-assigned callback that should be called to report property changes to Dash. */
  setProps: PropTypes.func,
};
