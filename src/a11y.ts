import type { Core, NodeSingular } from 'cytoscape';
import type { EdgeInfo, NodeInfo } from './types';

/** What the keyboard handler needs from the controller. */
export interface KeyboardHost {
  info(id: string): NodeInfo | EdgeInfo | null;
  describe(): string;
  select(nodeIds: string[]): unknown;
  /** Expand or collapse the orthogroup behind a node. */
  toggle(id: string): void;
}

const HIDDEN: Partial<CSSStyleDeclaration> = {
  position: 'absolute',
  width: '1px',
  height: '1px',
  margin: '-1px',
  padding: '0',
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
  border: '0',
};

const DIRECTIONS: Record<string, [number, number]> = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] };

/**
 * Makes the canvas keyboard-operable and announces what is selected in a live region.
 * Arrow keys: nearest visible node in that direction. Enter / Space: expand or collapse an orthogroup.
 * Escape: clear. + / -: zoom. D: read the description of the whole network. I: read the selected node again.
 */
export function attachKeyboard(cy: Core, host: KeyboardHost): () => void {
  const container = cy.container();
  if (!container || typeof document === 'undefined') return () => undefined;

  const previous = {
    tabindex: container.getAttribute('tabindex'),
    role: container.getAttribute('role'),
    label: container.getAttribute('aria-label'),
    roledescription: container.getAttribute('aria-roledescription'),
  };
  if (previous.tabindex === null) container.setAttribute('tabindex', '0');
  container.setAttribute('role', 'application');
  container.setAttribute('aria-roledescription', 'network graph');
  container.setAttribute(
    'aria-label',
    'Protein interaction network. Arrow keys move between nodes, Enter expands or collapses an orthogroup, D describes the network, Escape clears the selection.',
  );

  const live = document.createElement('div');
  live.setAttribute('role', 'status');
  live.setAttribute('aria-live', 'polite');
  Object.assign(live.style, HIDDEN);
  (container.parentElement ?? document.body).appendChild(live);
  const say = (text: string) => {
    live.textContent = '';
    // a changed text node is announced reliably, even when the same sentence repeats
    setTimeout(() => (live.textContent = text), 20);
  };

  const candidates = () =>
    cy
      .nodes()
      .filter(
        (n: NodeSingular) => n.style('display') !== 'none' && (n.hasClass('protein') || n.hasClass('ogroup')) && !n.hasClass('og-open'),
      );

  const current = (): NodeSingular | null => {
    const sel = cy.nodes(':selected').filter((n: NodeSingular) => n.hasClass('protein') || n.hasClass('ogroup'));
    return sel.nonempty() ? sel[0] : null;
  };

  const go = (n: NodeSingular) => {
    host.select([n.id()]);
    const ext = cy.extent();
    const p = n.position();
    if (ext.w > 0 && (p.x < ext.x1 || p.x > ext.x2 || p.y < ext.y1 || p.y > ext.y2)) cy.center(n);
    const info = host.info(n.id());
    say(info ? info.summary : (n.data('label') as string));
  };

  const move = (dir: [number, number]) => {
    const from = current();
    const nodes = candidates();
    if (nodes.empty()) return;
    if (!from) {
      // nothing selected: start at the node closest to the centre of the view
      const ext = cy.extent();
      const cx = ext.w > 0 ? (ext.x1 + ext.x2) / 2 : nodes.boundingBox().x1 + nodes.boundingBox().w / 2;
      const cyy = ext.w > 0 ? (ext.y1 + ext.y2) / 2 : nodes.boundingBox().y1 + nodes.boundingBox().h / 2;
      let best: NodeSingular | null = null;
      let bd = Infinity;
      nodes.forEach((n: NodeSingular) => {
        const d = Math.hypot(n.position().x - cx, n.position().y - cyy);
        if (d < bd) {
          bd = d;
          best = n;
        }
      });
      if (best) go(best);
      return;
    }
    const o = from.position();
    let best: NodeSingular | null = null;
    let bs = Infinity;
    nodes.forEach((n: NodeSingular) => {
      if (n.id() === from.id()) return;
      const dx = n.position().x - o.x;
      const dy = n.position().y - o.y;
      const dist = Math.hypot(dx, dy);
      if (dist === 0) return;
      const cos = (dx * dir[0] + dy * dir[1]) / dist;
      if (cos < 0.5) return; // within 60 degrees of the arrow
      const score = dist * (1 + 2 * (1 - cos));
      if (score < bs) {
        bs = score;
        best = n;
      }
    });
    if (best) go(best);
    else say('No further node in that direction.');
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const dir = DIRECTIONS[e.key];
    if (dir) {
      e.preventDefault();
      move(dir);
    } else if (e.key === 'Enter' || e.key === ' ') {
      const n = current();
      if (!n) return;
      // The orthogroup behind the node: the node itself, or the box of an expanded member.
      const group = n.hasClass('member') ? cy.getElementById(n.data('parent') as string) : n;
      if (!group.hasClass('ogroup')) return;
      e.preventDefault();
      host.toggle(n.id());
      // Read the state after the toggle: 'og-open' is set on an expanded orthogroup.
      say(`${group.hasClass('og-open') ? 'Expanded' : 'Collapsed'} ${group.data('label') as string}.`);
    } else if (e.key === 'Escape') {
      host.select([]);
      say('Selection cleared.');
    } else if (e.key === '+' || e.key === '=') {
      cy.zoom({ level: cy.zoom() * 1.25, renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 } });
    } else if (e.key === '-' || e.key === '_') {
      cy.zoom({ level: cy.zoom() / 1.25, renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 } });
    } else if (e.key === 'd' || e.key === 'D') {
      say(host.describe());
    } else if (e.key === 'i' || e.key === 'I') {
      const n = current();
      const info = n ? host.info(n.id()) : null;
      say(info ? info.summary : 'Nothing selected.');
    }
  };
  container.addEventListener('keydown', onKey);

  return () => {
    container.removeEventListener('keydown', onKey);
    live.remove();
    const restore = (name: string, v: string | null) => (v === null ? container.removeAttribute(name) : container.setAttribute(name, v));
    restore('tabindex', previous.tabindex);
    restore('role', previous.role);
    restore('aria-label', previous.label);
    restore('aria-roledescription', previous.roledescription);
  };
}
