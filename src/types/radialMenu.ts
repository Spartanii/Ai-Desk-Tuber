export type RadialCompassSlot = 'N' | 'NE' | 'E' | 'SE' | 'S' | 'SW' | 'W' | 'NW';

export interface RadialNode {
  id: string;
  label: string;
  shortLabel?: string;
  icon: string;
  accent?: string;
  kind: 'action' | 'toggle' | 'submenu';
  checked?: boolean;
  disabled?: boolean;
  danger?: boolean;
  slot?: RadialCompassSlot;
  children?: RadialNode[];
}

export interface RadialSessionPayload {
  sessionId: number;
  anchorX: number;
  anchorY: number;
  screenWidth: number;
  screenHeight: number;
  nodes: RadialNode[];
}

export interface RadialPointerTick {
  sessionId: number;
  x: number;
  y: number;
  rmbPressed: boolean;
  escPressed: boolean;
}
