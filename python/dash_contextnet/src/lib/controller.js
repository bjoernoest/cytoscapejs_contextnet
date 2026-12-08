// Imperative bridge between the Dash props and one Cytoscape core with its ContextNet controller.
// The React component only owns the container element and hands every prop change to `update`.
import cytoscape from 'cytoscape';
import fcose from 'cytoscape-fcose';
import bubbleSets from 'cytoscape-bubblesets';
import contextnet from 'cytoscape-contextnet';

let registered = false;
function registerExtensions() {
  if (registered) return;
  cytoscape.use(fcose);
  cytoscape.use(bubbleSets);
  cytoscape.use(contextnet);
  registered = true;
}

const EVENTS = ['data', 'mode', 'context', 'layout', 'overlay', 'edgeview', 'layers', 'select', 'expand', 'collapse'];
const CY_DEFAULTS = { wheelSensitivity: 0.25, minZoom: 0.05, maxZoom: 4 };

const key = (value) => JSON.stringify(value === undefined ? null : value);
const sameSelection = (a, b) =>
  key([...((a && a.proteins) || [])].sort()) === key([...((b && b.proteins) || [])].sort()) &&
  key([...((a && a.nodeIds) || [])].sort()) === key([...((b && b.nodeIds) || [])].sort());

/** Event payloads as JSON: the context event carries Sets and Maps, so only its summary is sent. */
function eventPayload(name, payload) {
  if (name === 'context') {
    const ctx = payload.context;
    return ctx ? { condition: ctx.options.condition, metric: ctx.metric, stats: ctx.stats } : { condition: null };
  }
  return payload;
}

function hintOptions(hints) {
  if (hints === null || hints === undefined || hints === false || hints === '') return null;
  if (hints === true) return true;
  if (typeof hints === 'string') return { style: hints };
  return hints;
}

const errorText = (err) => (err && err.message) || String(err);

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export default class Controller {
  constructor(container, setProps) {
    registerExtensions();
    this.container = container;
    this.setProps = setProps;
    this.cy = null;
    this.net = null;
    this.data = null;
    this.applied = { selection: key(null) };
    this.sent = {};
    this.props = null;
    this.running = false;
    this.dirty = false;
    this.destroyed = false;
    this.disposers = [];
    /** Key of the export request already handled (each request is answered once). */
    this.handledExport = null;
    if (typeof ResizeObserver === 'function') {
      this.resizeObserver = new ResizeObserver(() => this.cy && this.cy.resize());
      this.resizeObserver.observe(container);
    }
  }

  /** Apply the latest props. Calls never overlap: a change during a layout is applied when it finishes. */
  update(props) {
    this.props = props;
    if (this.running) {
      this.dirty = true;
      return;
    }
    this.running = true;
    (async () => {
      try {
        do {
          this.dirty = false;
          try {
            await this.apply(this.props);
          } catch (err) {
            // A bug here must not stop later updates.
            console.error('[dash-contextnet]', err);
            this.send({ error: `update: ${errorText(err)}` });
          }
        } while (this.dirty && !this.destroyed);
      } finally {
        this.running = false;
      }
    })();
  }

  destroy() {
    this.destroyed = true;
    if (this.resizeObserver) this.resizeObserver.disconnect();
    for (const dispose of this.disposers) dispose();
    delete this.container.contextnet;
    delete this.container.cy;
    if (this.net) this.net.destroy();
    if (this.cy) this.cy.destroy();
    this.net = this.cy = null;
  }

  /** setProps, but only for values that differ from what was last sent (avoids callback storms). */
  send(values) {
    const changed = {};
    for (const [name, value] of Object.entries(values)) {
      const k = key(value);
      if (this.sent[name] !== k) {
        this.sent[name] = k;
        changed[name] = value;
      }
    }
    if (!this.destroyed && Object.keys(changed).length) this.setProps(changed);
  }

  create(p) {
    this.cy = cytoscape({ container: this.container, ...CY_DEFAULTS, ...(p.cytoscape_options || {}) });
    this.net = this.cy.contextnet({
      data: p.data,
      compartmentMode: p.compartment_mode || 'pie',
      style: p.stylesheet || undefined,
    });
    const net = this.net;
    // For clientside callbacks: document.getElementById(id).contextnet is the ContextNet controller.
    this.container.contextnet = net;
    this.container.cy = this.cy;
    for (const name of EVENTS) {
      net.on(name, (payload) => {
        if (name === 'select') {
          const selection = { proteins: payload.proteins, nodeIds: payload.nodeIds, source: payload.source };
          // A selection made here is already applied: do not apply it again when the prop comes back.
          this.applied.selection = key(selection);
          this.send({ selection });
        }
        this.setProps({ last_event: { type: name, time: Date.now(), ...eventPayload(name, payload) } });
      });
    }
    this.cy.on('tap', 'node, edge', (event) => {
      const id = event.target.id();
      this.setProps({ last_event: { type: 'tap', time: Date.now(), id, info: net.info(id) } });
    });
  }

  async apply(p) {
    if (this.destroyed || !p.data) return;
    const errors = [];
    let attempted = false;
    const attempt = (what, fn) => {
      attempted = true;
      try {
        return fn();
      } catch (err) {
        errors.push(`${what}: ${errorText(err)}`);
        return undefined;
      }
    };
    const changed = (name) => key(p[name]) !== this.applied[name];
    const mark = (name) => (this.applied[name] = key(p[name]));

    let fresh = false;
    if (!this.net) {
      if (attempt('data', () => this.create(p)) === undefined && !this.net) {
        this.send({ error: errors.join('\n') });
        return;
      }
      fresh = true;
      mark('compartment_mode');
    } else if (p.data !== this.data) {
      attempt('data', () => this.net.setData(p.data));
      fresh = true;
    }
    this.data = p.data;
    const net = this.net;
    let relayout = fresh;
    const step = (name, fn, layout = true) => {
      if (!fresh && !changed(name)) return;
      mark(name);
      attempt(name, fn);
      if (layout) relayout = true;
    };

    step('compartment_mode', () => net.setCompartmentMode(p.compartment_mode || 'pie'));
    step('edge_layers', () => net.setEdgeLayers(p.edge_layers && p.edge_layers.length ? p.edge_layers : null));
    step('edge_view', () => net.setEdgeView(p.edge_view || { style: 'split', filter: null }));
    step('context', () => (p.context && p.context.condition ? net.contextualize(p.context) : net.clearContext()));
    const bubbles = { key: p.bubble_by, minSpecies: p.bubble_min_species, avoid: p.bubble_avoid };
    if (fresh || key(bubbles) !== this.applied.bubbles) {
      this.applied.bubbles = key(bubbles);
      attempt('bubble_by', () =>
        net.setBubbleBy(p.bubble_by || null, {
          minSpecies: p.bubble_min_species === null ? undefined : p.bubble_min_species,
          avoid: p.bubble_avoid === null ? undefined : p.bubble_avoid,
        }),
      );
    }
    step('hints', () => net.setCompartmentHints(hintOptions(p.hints)), false);
    step('semantic_zoom', () => net.setSemanticZoom(p.semantic_zoom || null), false);
    if (fresh || changed('keyboard') || changed('overlay_click')) {
      mark('keyboard');
      mark('overlay_click');
      for (const dispose of this.disposers) dispose();
      this.disposers = [];
      if (p.keyboard !== false) attempt('keyboard', () => this.disposers.push(net.enableKeyboard()));
      if (p.overlay_click !== false) attempt('overlay_click', () => this.disposers.push(net.enableOverlayClick()));
    }

    if (relayout || changed('layout')) {
      mark('layout');
      try {
        await net.layout(p.layout || {});
      } catch (err) {
        errors.push(`layout: ${errorText(err)}`);
      }
      if (this.destroyed) return;
    }

    // Python -> browser selection. Applied only when the prop value changes: other prop updates can arrive with
    // an older selection than the browser has (e.g. just after a click), which must not undo the click.
    if (changed('selection')) {
      mark('selection');
      const wanted = p.selection || { proteins: [], nodeIds: [] };
      if (!sameSelection(wanted, net.getSelection())) {
        attempt('selection', () => net.select({ proteins: wanted.proteins || [], nodeIds: wanted.nodeIds || [] }));
      }
    }
    // Rebuilds (new data, another mode) drop the selection: report that too.
    const current = net.getSelection();
    const lastSent = this.sent.selection ? JSON.parse(this.sent.selection) : null;
    if (!sameSelection(current, p.selection) && !sameSelection(current, lastSent)) {
      this.send({ selection: { ...current, source: 'api' } });
    }

    if (p.compute_metrics && (relayout || changed('compute_metrics'))) {
      attempt('metrics', () => this.send({ metrics: net.metrics() }));
    }
    mark('compute_metrics');

    const ctx = net.getContext();
    this.send({
      network_info: {
        mode: net.compartmentMode,
        conditions: [...net.conditions],
        metric: net.metric || null,
        overlayKeys: [...net.overlayKeys],
        annotationKeys: [...net.annotationKeys],
        layers: [...net.layers],
        shownLayers: net.shownEdgeLayers ? [...net.shownEdgeLayers] : null,
        units: net.units.map((u) => ({ id: u.id, label: u.label, species: u.species })),
        warnings: [...net.warnings],
        context: ctx ? ctx.stats : null,
        visible: {
          // Leaf nodes only: compartment and orthogroup boxes are compound parents.
          nodes: this.cy.nodes(':visible:childless').length,
          edges: this.cy.edges(':visible').length,
        },
      },
    });

    // Each request is handled once; it is reset to null afterwards, and a render that still carries it is skipped.
    if (!p.export_request) this.handledExport = null;
    else if (key(p.export_request) !== this.handledExport) {
      this.handledExport = key(p.export_request);
      const request = p.export_request;
      const format = request.format === 'svg' ? 'svg' : 'png';
      try {
        const result =
          format === 'svg'
            ? { content: net.exportSvg(request.options || {}), base64: false, type: 'image/svg+xml' }
            : { content: await blobToBase64(await net.exportPng(request.options || {})), base64: true, type: 'image/png' };
        result.filename = request.filename || `contextnet.${format}`;
        result.request = request;
        if (!this.destroyed) this.setProps({ export_result: result, export_request: null });
      } catch (err) {
        errors.push(`export: ${errorText(err)}`);
      }
    }

    // `error` describes the last update that did something; a re-render that changed nothing keeps it.
    if (attempted || errors.length) this.send({ error: errors.length ? errors.join('\n') : null });
  }
}
