/** The contract map of How it works: its boxes, the arrows between them and what each chapter lights. */

// Drawn in a 1000 × 560 box; nodes are HTML laid over the SVG at the same proportions, so text stays real text.
export const W = 1000;
export const H = 560;

export type NodeId = 'you' | 'leader' | 'factory' | 'vault' | 'core' | 'router' | 'accFactory' | 'account' | 'hlVault';
export type EdgeId =
  | 'deposit'
  | 'payout'
  | 'clones'
  | 'orders'
  | 'value'
  | 'strict'
  | 'apiKey'
  | 'creationFee'
  | 'feeShares'
  | 'perUser'
  | 'depositFee'
  | 'deposits';

export type MapNode = {
  id: NodeId;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  side: 'evm' | 'core' | 'actor';
};

export const NODES: MapNode[] = [
  { id: 'you', name: '', x: 140, y: 40, w: 140, h: 40, side: 'actor' },
  { id: 'leader', name: '', x: 860, y: 40, w: 140, h: 40, side: 'actor' },
  { id: 'factory', name: 'VaultFactory', x: 140, y: 170, w: 210, h: 96, side: 'evm' },
  { id: 'vault', name: 'OpenVault', x: 500, y: 170, w: 210, h: 96, side: 'evm' },
  { id: 'core', name: 'HyperCore', x: 860, y: 170, w: 210, h: 96, side: 'core' },
  { id: 'router', name: 'FeeRouter', x: 500, y: 335, w: 210, h: 96, side: 'evm' },
  { id: 'accFactory', name: 'VaultAccountFactory', x: 140, y: 495, w: 210, h: 96, side: 'evm' },
  { id: 'account', name: 'VaultAccount', x: 500, y: 495, w: 210, h: 96, side: 'evm' },
  { id: 'hlVault', name: 'Hyperliquid vault', x: 860, y: 495, w: 210, h: 96, side: 'core' },
];

export type Edge = {
  id: EdgeId;
  from: NodeId;
  to: NodeId;
  points: [number, number][];
  label: [number, number, 'start' | 'middle' | 'end'];
};

export const EDGES: Edge[] = [
  {
    id: 'deposit',
    from: 'you',
    to: 'vault',
    points: [
      [210, 32],
      [480, 32],
      [480, 118],
    ],
    label: [345, 22, 'middle'],
  },
  {
    id: 'payout',
    from: 'vault',
    to: 'you',
    points: [
      [460, 122],
      [460, 52],
      [214, 52],
    ],
    label: [345, 72, 'middle'],
  },
  {
    id: 'clones',
    from: 'factory',
    to: 'vault',
    points: [
      [245, 170],
      [391, 170],
    ],
    label: [318, 160, 'middle'],
  },
  {
    id: 'orders',
    from: 'vault',
    to: 'core',
    points: [
      [605, 158],
      [751, 158],
    ],
    label: [678, 148, 'middle'],
  },
  {
    id: 'value',
    from: 'core',
    to: 'vault',
    points: [
      [755, 184],
      [609, 184],
    ],
    label: [682, 206, 'middle'],
  },
  {
    id: 'strict',
    from: 'leader',
    to: 'vault',
    points: [
      [790, 40],
      [520, 40],
      [520, 118],
    ],
    label: [655, 60, 'middle'],
  },
  {
    id: 'apiKey',
    from: 'leader',
    to: 'core',
    points: [
      [860, 60],
      [860, 118],
    ],
    label: [850, 95, 'end'],
  },
  {
    id: 'creationFee',
    from: 'factory',
    to: 'router',
    points: [
      [140, 218],
      [140, 335],
      [391, 335],
    ],
    label: [150, 300, 'start'],
  },
  {
    id: 'feeShares',
    from: 'vault',
    to: 'router',
    points: [
      [500, 218],
      [500, 283],
    ],
    label: [510, 256, 'start'],
  },
  {
    id: 'perUser',
    from: 'accFactory',
    to: 'account',
    points: [
      [245, 495],
      [391, 495],
    ],
    label: [318, 485, 'middle'],
  },
  {
    id: 'depositFee',
    from: 'account',
    to: 'router',
    points: [
      [500, 447],
      [500, 387],
    ],
    label: [510, 422, 'start'],
  },
  {
    id: 'deposits',
    from: 'account',
    to: 'hlVault',
    points: [
      [605, 495],
      [751, 495],
    ],
    label: [678, 485, 'middle'],
  },
];

/** What each chapter lights up; everything else dims. */
export const CHAPTERS: { id: string; edges: EdgeId[] }[] = [
  { id: 'overview', edges: EDGES.map((edge) => edge.id) },
  { id: 'create', edges: ['clones', 'creationFee'] },
  { id: 'deposit', edges: ['deposit', 'value', 'orders'] },
  { id: 'trade', edges: ['strict', 'apiKey', 'orders'] },
  { id: 'withdraw', edges: ['value', 'payout'] },
  { id: 'fees', edges: ['creationFee', 'feeShares', 'depositFee'] },
  { id: 'hl', edges: ['perUser', 'deposits', 'depositFee'] },
];

export const pathOf = (points: [number, number][]) => `M${points.map(([x, y]) => `${x},${y}`).join(' L')}`;

/** A chevron at the end of the edge's last segment. */
export function head(points: [number, number][]): string {
  const [x1, y1] = points[points.length - 2];
  const [x2, y2] = points[points.length - 1];
  const a = Math.atan2(y2 - y1, x2 - x1);
  const s = 9;
  const p = (da: number) => `${x2 - s * Math.cos(a + da)},${y2 - s * Math.sin(a + da)}`;
  return `M${p(0.5)} L${x2},${y2} L${p(-0.5)}`;
}
