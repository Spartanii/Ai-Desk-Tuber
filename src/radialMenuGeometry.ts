import type { RadialCompassSlot, RadialNode } from './types/radialMenu';

export const DEAD_ZONE_R = 38;
export const EDGE_MARGIN = 176;
export const BACK_NODE_ID = '__radial_back__';

export const SLOT_ANGLES_DEG: Record<RadialCompassSlot, number> = {
  N: -90,
  NE: -45,
  E: 0,
  SE: 45,
  S: 90,
  SW: 135,
  W: 180,
  NW: -135,
};

export function clampCenter(
  x: number,
  y: number,
  screenW: number,
  screenH: number,
  margin = EDGE_MARGIN
): { cx: number; cy: number } {
  const minX = Math.min(margin, screenW / 2);
  const maxX = Math.max(minX, screenW - margin);
  const minY = Math.min(margin, screenH / 2);
  const maxY = Math.max(minY, screenH - margin);
  return {
    cx: Math.round(Math.max(minX, Math.min(maxX, x))),
    cy: Math.round(Math.max(minY, Math.min(maxY, y))),
  };
}

export function wrapAngleRad(a: number): number {
  let r = a;
  while (r <= -Math.PI) r += 2 * Math.PI;
  while (r > Math.PI) r -= 2 * Math.PI;
  return r;
}

/**
 * Builds the displayed nodes + angles for a layer.
 * - Root layer (depth 0): uses fixed 8-compass slots (`N, NE, E, ...`).
 * - Submenu layers (depth >= 1): injects a dedicated `↩ 返回上层` wedge at `returnAngleRad`
 *   (exact opposite direction of the flick that entered this submenu!) and distributes the
 *   submenu's items evenly across the remaining circle so returning NEVER crosses another option!
 */
export function buildLayerLayout(
  rawNodes: RadialNode[],
  returnAngleRad: number | null
): { nodes: RadialNode[]; anglesRad: number[] } {
  if (returnAngleRad === null) {
    const allHaveSlots = rawNodes.length > 0 && rawNodes.every((n) => Boolean(n.slot));
    const anglesRad = allHaveSlots
      ? rawNodes.map((n) => ((SLOT_ANGLES_DEG[n.slot!] ?? -90) * Math.PI) / 180)
      : rawNodes.map((_, i) => -Math.PI / 2 + (2 * Math.PI * i) / Math.max(1, rawNodes.length));
    return { nodes: rawNodes, anglesRad };
  }

  const backNode: RadialNode = {
    id: BACK_NODE_ID,
    label: '返回上一层轮盘',
    shortLabel: '返回上层',
    icon: '↩',
    accent: '#C4B5FD',
    kind: 'submenu',
  };

  const total = rawNodes.length + 1;
  const step = (2 * Math.PI) / total;
  // Slot 0 is `↩ 返回上层` anchored right at `returnAngleRad`; remaining items fan clockwise
  const nodes: RadialNode[] = [backNode, ...rawNodes];
  const anglesRad: number[] = nodes.map((_, i) => wrapAngleRad(returnAngleRad + i * step));
  return { nodes, anglesRad };
}
