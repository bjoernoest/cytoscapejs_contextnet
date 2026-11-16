// Captures the browser figures with ContextNet's own exportPng. Run in the demo page (console or a browser tool):
//   1. python3 scripts/shot-server.py            (receives the images in docs/figures/data/shots/)
//   2. npm run dev, open /?data=<dataset>, paste this file; it captures the figures of that dataset:
//      photorespiration -> fig2_*, fig7_*   aba_drought -> fig6_*   flowering_time -> fig8
// Layouts use a seeded Math.random, so a capture is repeatable for the same data and package version.
(async () => {
  const dataset = new URLSearchParams(location.search).get('data');
  const SERVER = 'http://127.0.0.1:5199';
  const seeded = (seed) => {
    let a = seed >>> 0;
    Math.random = () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };
  const send = async (name, png = true) => {
    const body = png ? await net.exportPng({ scale: 2 }) : net.exportSvg();
    await fetch(`${SERVER}/${name}.${png ? 'png' : 'svg'}`, { method: 'POST', body });
  };
  const view = async ({ mode = 'pie', layout = {}, bubbles = null, minSpecies = 1, hints = null }) => {
    net.clearContext();
    net.setBubbleBy(null);
    net.setCompartmentHints(null);
    net.setCompartmentMode(mode);
    seeded(42);
    net.clearLayoutCache();
    await net.layout({ cache: false, ...layout });
    if (bubbles) net.setBubbleBy(bubbles, { minSpecies });
    if (hints) net.setCompartmentHints(hints);
    cy.fit(cy.elements().not('.ctx-hidden'), 30);
    await new Promise((r) => setTimeout(r, 1200));
  };
  const anchored = { algorithm: 'anchored', anchored: { centres: 'fixed', strength: 0.3 } };
  const done = [];
  const shot = async (name, opts) => {
    await view(opts);
    await send(name);
    done.push(name);
  };
  if (dataset === 'photorespiration') {
    for (const mode of ['pie', 'clones', 'bubbles']) await shot(`fig2_${mode}`, { mode });
    await shot('fig7_fcose', { hints: { style: 'territories', by: 'compartment' } });
    await shot('fig7_anchored', { layout: anchored, hints: { style: 'territories', by: 'compartment' } });
  } else if (dataset === 'aba_drought') {
    await shot('fig6_all', { layout: anchored, bubbles: 'process' });
    await shot('fig6_shared', { layout: anchored, bubbles: 'process', minSpecies: 2 });
  } else if (dataset === 'flowering_time') {
    await shot('fig8', { mode: 'orthogroup-nodes', bubbles: 'trait', hints: { style: 'territories', by: 'compartment' } });
    await send('fig8', false);
  }
  return done.join(', ');
})();
