import type { StylesheetJson } from 'cytoscape';
import { MAX_PIE_SLICES } from './elements';

/**
 * Default stylesheet. Users can append their own styles after these
 * (`cy.style().fromJson([...net.stylesheet(), ...mine])`).
 */
export function defaultStylesheet(): StylesheetJson {
  const pie: Record<string, unknown> = { 'pie-size': '92%' };
  // One rule per slice, applied only where the slice is used: most nodes have one to three slices, and mapping all
  // MAX_PIE_SLICES colours and sizes on every node made the first style pass about three times slower.
  const sliceRules = Array.from({ length: MAX_PIE_SLICES }, (_, k) => {
    const i = k + 1;
    return {
      selector: `node.protein.pie[pf${i} > 0], node.ogroup[pf${i} > 0]`,
      style: { [`pie-${i}-background-color`]: `data(pc${i})`, [`pie-${i}-background-size`]: `data(pf${i})` },
    };
  });

  return [
    {
      selector: 'node.protein',
      style: {
        label: 'data(label)',
        'font-size': 9,
        'text-valign': 'bottom',
        'text-margin-y': 3,
        'text-wrap': 'ellipsis',
        'text-max-width': '70px',
        width: 22,
        height: 22,
        'background-color': 'data(color)',
        'border-width': 0,
        'min-zoomed-font-size': 7,
      },
    },
    // size/colour driven by expression once a context is active
    { selector: 'node.protein[ctxSize]', style: { width: 'data(ctxSize)', height: 'data(ctxSize)' } },
    {
      selector: 'node.protein[ctxColor]',
      style: { 'border-width': 5, 'border-color': 'data(ctxColor)' },
    },
    // species halo (multispecies networks)
    {
      selector: 'node.protein[speciesColor]',
      style: {
        'underlay-color': 'data(speciesColor)',
        'underlay-opacity': 0.55,
        'underlay-padding': 4,
        'underlay-shape': 'ellipse',
      },
    },
    { selector: 'node.protein.linker', style: { 'border-style': 'dashed' } },
    { selector: 'node.protein.pie', style: pie as never },
    {
      selector: 'node.compartment',
      style: {
        label: 'data(label)',
        'text-valign': 'top',
        'text-halign': 'center',
        'font-size': 14,
        'font-weight': 'bold',
        color: '#333',
        shape: 'round-rectangle',
        'background-color': 'data(color)',
        'background-opacity': 0.12,
        'border-width': 1.5,
        'border-color': 'data(color)',
        'border-opacity': 0.8,
        padding: '18px',
      },
    },
    {
      // anchored layouts do not keep members of a box together, so the box would only mislead
      selector: 'node.compartment.box-off',
      style: { 'background-opacity': 0, 'border-width': 0, label: '' },
    },
    {
      selector: 'node.orthogroup',
      style: {
        'background-opacity': 0.06,
        'border-style': 'dashed',
        'font-size': 11,
        'font-weight': 'normal',
        padding: '12px',
      },
    },
    // orthogroup-nodes mode: pie = species composition, size = member count
    {
      selector: 'node.ogroup',
      style: {
        ...(pie as object),
        label: 'data(label)',
        'font-size': 9,
        'text-valign': 'bottom',
        'text-margin-y': 3,
        width: 'data(size)',
        height: 'data(size)',
        'background-color': '#ffffff',
        'border-width': 1,
        'border-color': '#6b6f76',
        'min-zoomed-font-size': 7,
      },
    },
    { selector: 'node.ogroup.singleton', style: { 'border-style': 'dotted' } },
    ...sliceRules,
    // expanded orthogroup (semantic zoom): a box around its member proteins
    {
      selector: 'node.ogroup.og-open',
      style: {
        ...Object.fromEntries(Array.from({ length: MAX_PIE_SLICES }, (_, i) => [`pie-${i + 1}-background-size`, 0])),
        shape: 'round-rectangle',
        'background-color': '#6b6f76',
        'background-opacity': 0.07,
        'border-width': 1,
        'border-style': 'dashed',
        'border-color': '#6b6f76',
        'text-valign': 'top',
        'text-margin-y': -4,
        'font-size': 11,
        padding: '14px',
      },
    },
    { selector: 'node.ogroup[ctxColor]', style: { 'border-width': 5, 'border-color': 'data(ctxColor)' } },
    { selector: 'node.ogroup.linker', style: { 'border-style': 'dashed' } },
    // members changed in both directions (border colour shows the strongest change)
    { selector: 'node.ogroup[?exprMixed]', style: { 'border-style': 'double', 'border-width': 7 } },
    {
      selector: 'node.hub',
      style: { width: 1, height: 1, opacity: 0, events: 'no', label: '' },
    },
    {
      selector: 'edge.interaction',
      style: {
        width: 1.2,
        'line-color': '#9aa0a6',
        opacity: 0.6,
        'curve-style': 'bezier',
      },
    },
    {
      selector: 'edge.interaction.cross',
      style: { 'line-color': '#7a7f85', 'line-style': 'solid', width: 1.6 },
    },
    // after the generic interaction rules: orthogroup edges also carry the 'interaction' class, and their species
    // or category colour must win over the grey of plain interactions
    {
      selector: 'edge.ogedge',
      style: { 'line-color': 'data(color)', width: 'data(width)', opacity: 0.85, 'curve-style': 'bezier' },
    },
    // merged edge view: dashed = lineage-specific / untestable, dotted = only cross-species
    { selector: 'edge.ogmerged[category = "specific"]', style: { 'line-style': 'dashed' } },
    { selector: 'edge.ogmerged[category = "untestable"]', style: { 'line-style': 'dotted' } },
    {
      selector: 'edge.identity',
      style: {
        width: 1.2,
        'line-style': 'dashed',
        'line-color': '#c0392b',
        opacity: 0.7,
        'curve-style': 'straight',
      },
    },
    { selector: 'edge.hubedge', style: { opacity: 0, events: 'no', width: 0.1 } },
    // no measurement for the condition (ContextOptions.unmeasured: 'keep'): faded, dotted outline
    {
      selector: 'node.protein.unmeasured, node.ogroup.unmeasured',
      style: { opacity: 0.55, 'border-width': 2, 'border-style': 'dotted', 'border-color': '#8a8f96' },
    },
    { selector: '.ctx-hidden, .ef-off, .ex-off', style: { display: 'none' } },
    { selector: '.ctx-dim', style: { opacity: 0.08, 'text-opacity': 0 } },
    { selector: 'node:selected', style: { 'overlay-color': '#000', 'overlay-opacity': 0.12 } },
  ] as StylesheetJson;
}
