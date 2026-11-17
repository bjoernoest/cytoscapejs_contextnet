// Glue between Dash clientside callbacks and ContextNet.
// One Cytoscape instance and one ContextNet controller per container id.
(function () {
  const instances = {};

  function create(containerId, data, mode, selectionStoreId) {
    instances[containerId]?.net.destroy();
    instances[containerId]?.cy.destroy();
    const cy = window.cytoscape({
      container: document.getElementById(containerId),
      wheelSensitivity: 0.25,
      minZoom: 0.1,
      maxZoom: 4,
    });
    const net = cy.contextnet({ data: data.network, compartmentMode: mode });
    // Browser -> Python: push the selection into a dcc.Store.
    net.on('select', function (selection) {
      window.dash_clientside.set_props(selectionStoreId, {
        data: { proteins: selection.proteins, nodeIds: selection.nodeIds },
      });
    });
    return (instances[containerId] = { cy: cy, net: net, name: data.name, mode: mode, bubbleBy: null, hints: '' });
  }

  /**
   * Build or update the network in `containerId` and return `net.metrics()`.
   * `o`: { data, mode, condition, threshold, keepLinkers, bubbleBy, hints, hintsBy, selectionStore }
   */
  async function update(containerId, o) {
    if (!o.data) return window.dash_clientside.no_update;
    try {
      let inst = instances[containerId];
      if (!inst || inst.name !== o.data.name || !document.body.contains(inst.cy.container())) {
        inst = create(containerId, o.data, o.mode, o.selectionStore);
      } else if (inst.mode !== o.mode) {
        inst.net.setCompartmentMode(o.mode);
        inst.mode = o.mode;
      }
      const net = inst.net;

      // Overlays, as in the demo: bubble paths by one key, soft background hints by another.
      // A key left over from the previous dataset is ignored until Python has reset the control.
      const key = (k) => (net.overlayKeys.includes(k) ? k : null);
      const bubbleBy = key(o.bubbleBy);
      if (bubbleBy !== inst.bubbleBy) {
        net.setBubbleBy(bubbleBy);
        inst.bubbleBy = bubbleBy;
      }
      const hintsBy = key(o.hintsBy);
      const hints = o.hints && hintsBy ? o.hints + ':' + hintsBy : '';
      if (hints !== inst.hints) {
        net.setCompartmentHints(hints ? { style: o.hints, by: hintsBy } : null);
        inst.hints = hints;
      }

      if (o.condition) {
        net.contextualize({ condition: o.condition, threshold: o.threshold, keepLinkers: !!o.keepLinkers });
      } else {
        net.clearContext();
      }
      await net.layout({ scope: 'visible', cache: true });
      return net.metrics();
    } catch (err) {
      console.error(err);
      return { error: String((err && err.message) || err) };
    }
  }

  window.contextnetDash = {
    update: update,
    /** The ContextNet controller for a container, e.g. for extra clientside callbacks. */
    get: function (containerId) {
      return instances[containerId] ? instances[containerId].net : undefined;
    },
  };
})();
