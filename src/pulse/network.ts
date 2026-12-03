/**
 * 脉冲网络的端口布局、校验、内容签名与内置教学网络。
 * 纯函数 / 纯数据，不依赖 DOM。
 */
import type {
  PulseInjection,
  PulseNetwork,
  PulseNode,
  PulseNodeKind,
  PulseWire,
  PortRef,
} from './types';

export const SQRT2_INV = 1 / Math.SQRT2;
/** 能量守恒容差（题面要求 1e-8） */
export const ENERGY_TOL = 1e-8;
/** 判定复振幅“非零活动”的模平方阈值（严格 0 传播不会产生残差） */
export const ACTIVE_EPS2 = 1e-24;

export function portKey(nodeId: string, port: string): string {
  return `${nodeId}::${port}`;
}

export function refKey(r: PortRef): string {
  return portKey(r.nodeId, r.port);
}

export interface PortDef {
  id: string;
  name: string;
  side: 'in' | 'out';
  /** 相对节点中心的画布偏移 */
  dx: number;
  dy: number;
}

export interface NodeLayout {
  w: number;
  h: number;
  inputs: PortDef[];
  outputs: PortDef[];
}

/** 各器件的端口定义与画布尺寸（端口锚点由节点中心 + 偏移得到） */
export const NODE_LAYOUT: Record<PulseNodeKind, NodeLayout> = {
  bs: {
    w: 108,
    h: 84,
    inputs: [
      { id: 'a', name: '入 a', side: 'in', dx: -54, dy: -21 },
      { id: 'b', name: '入 b', side: 'in', dx: -54, dy: 21 },
    ],
    outputs: [
      { id: 'o1', name: '出 1', side: 'out', dx: 54, dy: -21 },
      { id: 'o2', name: '出 2', side: 'out', dx: 54, dy: 21 },
    ],
  },
  phase: {
    w: 96,
    h: 60,
    inputs: [{ id: 'in', name: '入', side: 'in', dx: -48, dy: 0 }],
    outputs: [{ id: 'out', name: '出', side: 'out', dx: 48, dy: 0 }],
  },
  detector: {
    w: 96,
    h: 60,
    inputs: [{ id: 'in', name: '入', side: 'in', dx: -48, dy: 0 }],
    outputs: [],
  },
};

export function getPortDef(node: PulseNode, port: string): PortDef | null {
  const layout = NODE_LAYOUT[node.kind];
  return [...layout.inputs, ...layout.outputs].find((p) => p.id === port) ?? null;
}

export function isInputPort(node: PulseNode, port: string): boolean {
  return NODE_LAYOUT[node.kind].inputs.some((p) => p.id === port);
}

export function isOutputPort(node: PulseNode, port: string): boolean {
  return NODE_LAYOUT[node.kind].outputs.some((p) => p.id === port);
}

/** 端口在画布坐标系中的绝对锚点 */
export function portAnchor(node: PulseNode, port: string): { x: number; y: number } {
  const def = getPortDef(node, port);
  if (!def) return { x: node.x, y: node.y };
  return { x: node.x + def.dx, y: node.y + def.dy };
}

export function pulseId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

export function createPulseNetwork(name: string): PulseNetwork {
  const now = Date.now();
  return {
    id: pulseId('pn'),
    name,
    nodes: [],
    wires: [],
    injections: [],
    createdAt: now,
    updatedAt: now,
  };
}

export interface PulseValidation {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

/**
 * 网络校验。回环（含短延迟环）合法——每条连线延迟 ≥1，输出只进未来槽，
 * 不会产生零时无限循环；这里不拒绝任何有向环。
 */
export function validatePulseNetwork(net: PulseNetwork): PulseValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const nodeById = new Map<string, PulseNode>();
  for (const n of net.nodes) {
    if (nodeById.has(n.id)) errors.push(`器件 id 重复：${n.id}`);
    nodeById.set(n.id, n);
    if (!NODE_LAYOUT[n.kind]) errors.push(`器件 ${n.label || n.id} 类型未知：${String(n.kind)}`);
    if (!Number.isFinite(n.x) || !Number.isFinite(n.y)) errors.push(`器件 ${n.label || n.id} 坐标非法`);
    if (n.kind === 'phase' && (n.phiDeg === undefined || !Number.isFinite(n.phiDeg))) {
      errors.push(`相移器 ${n.label || n.id} 的相位不是有限数`);
    }
  }

  const inWireCount = new Map<string, number>();
  const outWireCount = new Map<string, number>();
  const wireIds = new Set<string>();
  for (const w of net.wires) {
    if (wireIds.has(w.id)) errors.push(`连线 id 重复：${w.id}`);
    wireIds.add(w.id);
    const fromNode = nodeById.get(w.from.nodeId);
    const toNode = nodeById.get(w.to.nodeId);
    if (!fromNode) {
      errors.push(`连线 ${w.id} 的起点器件不存在：${w.from.nodeId}`);
      continue;
    }
    if (!toNode) {
      errors.push(`连线 ${w.id} 的终点器件不存在：${w.to.nodeId}`);
      continue;
    }
    if (!isOutputPort(fromNode, w.from.port)) {
      errors.push(`连线 ${w.id} 起点不是输出端：${fromNode.label}.${w.from.port}`);
    }
    if (!isInputPort(toNode, w.to.port)) {
      errors.push(`连线 ${w.id} 终点不是输入端：${toNode.label}.${w.to.port}`);
    }
    if (!Number.isInteger(w.delay) || w.delay < 1) {
      errors.push(`连线 ${w.id} 延迟必须是正整数（当前 ${String(w.delay)}）`);
    }
    const fk = refKey(w.from);
    const tk = refKey(w.to);
    outWireCount.set(fk, (outWireCount.get(fk) ?? 0) + 1);
    inWireCount.set(tk, (inWireCount.get(tk) ?? 0) + 1);
    if (w.from.nodeId === w.to.nodeId && w.from.port === w.to.port) {
      errors.push(`连线 ${w.id} 不能把端口直接连到自身同一端口`);
    }
  }
  for (const [k, c] of outWireCount) {
    if (c > 1) errors.push(`输出端 ${k} 接了 ${c} 条连线；出端最多一条，分支请用分束器`);
  }
  for (const [k, c] of inWireCount) {
    if (c > 1) errors.push(`输入端 ${k} 接了 ${c} 条连线；入端最多一条`);
  }

  // 注入校验
  const injKeys = new Set<string>();
  for (const inj of net.injections) {
    const node = nodeById.get(inj.nodeId);
    if (!node) {
      errors.push(`注入 ${inj.id} 的目标器件不存在：${inj.nodeId}`);
      continue;
    }
    if (!isInputPort(node, inj.port)) {
      errors.push(`注入 ${inj.id} 的目标不是输入端：${node.label}.${inj.port}`);
    }
    const k = portKey(inj.nodeId, inj.port);
    if (inWireCount.has(k)) {
      errors.push(
        `注入 ${inj.id} 指向 ${node.label}.${inj.port}，该入端已有上游连线（含回环反馈）；只允许在未连接上游的入端注入`,
      );
    }
    if (!Number.isInteger(inj.t) || inj.t < 0) {
      errors.push(`注入 ${inj.id} 的时槽必须是非负整数（当前 ${String(inj.t)}）`);
    }
    if (!Number.isFinite(inj.re) || !Number.isFinite(inj.im)) {
      errors.push(`注入 ${inj.id} 的复振幅不是有限数`);
    }
    injKeys.add(`${k}@${inj.t}`);
  }
  // 同端同槽多条注入本身合法（引擎先相加），这里仅提示数量，不报错
  const mergeGroups = new Map<string, number>();
  for (const inj of net.injections) {
    const g = `${portKey(inj.nodeId, inj.port)}@${inj.t}`;
    mergeGroups.set(g, (mergeGroups.get(g) ?? 0) + 1);
  }
  for (const [g, c] of mergeGroups) {
    if (c > 1) warnings.push(`同端同槽 ${g} 有 ${c} 条注入，将先按复振幅相加再传播`);
  }

  // 连通性提示（不阻止运行）
  const detectors = net.nodes.filter((n) => n.kind === 'detector');
  if (detectors.length === 0) warnings.push('网络中没有探测端，所有能量只能从悬空输出离开或留在延迟环中');
  if (net.injections.length === 0) warnings.push('没有任何注入脉冲，运行结果将全为 0（空输入）');
  if (net.nodes.length === 0) errors.push('网络为空：请先添加分束器 / 相移器 / 探测端');

  return { ok: errors.length === 0, errors, warnings };
}

/** 所有“未连接上游连线”的输入端口——唯一允许注入的位置 */
export function injectableInputPorts(net: PulseNetwork): PortRef[] {
  const wired = new Set(net.wires.map((w) => refKey(w.to)));
  const out: PortRef[] = [];
  for (const n of net.nodes) {
    for (const p of NODE_LAYOUT[n.kind].inputs) {
      if (!wired.has(portKey(n.id, p.id))) out.push({ nodeId: n.id, port: p.id });
    }
  }
  return out;
}

/** 简易稳定内容签名（FNV-1a），用于运行/曲线与网络定义的对应 */
export function pulseSignature(net: PulseNetwork): string {
  const canonical = JSON.stringify({
    n: net.nodes.map((n) => [n.id, n.kind, n.label, n.x, n.y, n.phiDeg ?? null]),
    w: net.wires.map((w) => [w.id, w.from, w.to, w.delay]),
    i: net.injections.map((i) => [i.id, i.nodeId, i.port, i.t, i.re, i.im]),
  });
  let h = 0x811c9dc5;
  for (let i = 0; i < canonical.length; i++) {
    h ^= canonical.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `psig_${(h >>> 0).toString(16).padStart(8, '0')}`;
}

/** 深拷贝（structuredClone 在目标运行时与 jsdom 中均可用） */
export function cloneNetwork(net: PulseNetwork): PulseNetwork {
  return structuredClone(net);
}

// ---------------------------------------------------------------------------
// 内置教学网络（固定 id，便于引擎测试与一键复现题面判定实验）
// ---------------------------------------------------------------------------

export interface MZOptions {
  /** 上臂相移器相位（度），默认 0 */
  phiUpperDeg?: number;
  /** 下臂相移器相位（度），默认 0；设 180 即“一支再乘 -1” */
  phiLowerDeg?: number;
  /** 下臂相对上臂额外增加的延迟槽数（默认 0；设 1 即一支延后一槽） */
  extraDelayLower?: number;
  /** 注入复振幅（默认 1+0i，打在首分束器 a 口） */
  ampRe?: number;
  ampIm?: number;
}

/**
 * 题面基准马赫-曾德尔离散脉冲网络：
 * 首分束器 bs1 的 a 口注入 1、b 口悬空为 0；
 * bs1.o1 经 ps1 到 bs2.a（两跳各延迟 1），
 * bs1.o2 经 ps2 到 bs2.b（两跳，下臂可加额外延迟/相位）；
 * bs2 两个输出各接一个探测端。
 * 等长 + 双 0 相位：det1(接 o1) 恒 0、det2(接 o2) 在汇合槽为 1；
 * 一支乘 -1（φ=180）：两探测端互换；
 * 下臂 +1 槽：两臂不再同槽汇合，无同槽消光，总探测能量仍为 1。
 */
export function machZehnderNetwork(opts: MZOptions = {}): PulseNetwork {
  const phiUpper = opts.phiUpperDeg ?? 0;
  const phiLower = opts.phiLowerDeg ?? 0;
  const extra = opts.extraDelayLower ?? 0;
  const now = Date.now();
  const net: PulseNetwork = {
    id: 'mz-network',
    name: '马赫-曾德尔相干脉冲干涉仪',
    createdAt: now,
    updatedAt: now,
    nodes: [
      { id: 'bs1', kind: 'bs', label: '分束器①', x: 130, y: 250 },
      { id: 'ps1', kind: 'phase', label: '上臂相移', x: 380, y: 130, phiDeg: phiUpper },
      { id: 'ps2', kind: 'phase', label: '下臂相移', x: 380, y: 370, phiDeg: phiLower },
      { id: 'bs2', kind: 'bs', label: '分束器②', x: 630, y: 250 },
      { id: 'det1', kind: 'detector', label: '探测 D1（出1）', x: 900, y: 130 },
      { id: 'det2', kind: 'detector', label: '探测 D2（出2）', x: 900, y: 370 },
    ],
    wires: [
      { id: 'w-u1', from: { nodeId: 'bs1', port: 'o1' }, to: { nodeId: 'ps1', port: 'in' }, delay: 1 },
      { id: 'w-u2', from: { nodeId: 'ps1', port: 'out' }, to: { nodeId: 'bs2', port: 'a' }, delay: 1 },
      { id: 'w-l1', from: { nodeId: 'bs1', port: 'o2' }, to: { nodeId: 'ps2', port: 'in' }, delay: 1 },
      { id: 'w-l2', from: { nodeId: 'ps2', port: 'out' }, to: { nodeId: 'bs2', port: 'b' }, delay: 1 + extra },
      { id: 'w-d1', from: { nodeId: 'bs2', port: 'o1' }, to: { nodeId: 'det1', port: 'in' }, delay: 1 },
      { id: 'w-d2', from: { nodeId: 'bs2', port: 'o2' }, to: { nodeId: 'det2', port: 'in' }, delay: 1 },
    ],
    injections: [
      { id: 'inj-main', nodeId: 'bs1', port: 'a', t: 0, re: opts.ampRe ?? 1, im: opts.ampIm ?? 0 },
    ],
  };
  return net;
}

/** 短延迟回环网络：bs 的 o1 以 1 槽延迟反馈到 b 口，a 口注入，o2 接探测端。 */
export function loopNetwork(): PulseNetwork {
  const now = Date.now();
  return {
    id: 'loop-network',
    name: '短延迟回环（连续时槽有光）',
    createdAt: now,
    updatedAt: now,
    nodes: [
      { id: 'lb', kind: 'bs', label: '回环分束器', x: 260, y: 280 },
      { id: 'ld', kind: 'detector', label: '回环探测 D', x: 700, y: 280 },
    ],
    wires: [
      { id: 'wl-fb', from: { nodeId: 'lb', port: 'o1' }, to: { nodeId: 'lb', port: 'b' }, delay: 1 },
      { id: 'wl-out', from: { nodeId: 'lb', port: 'o2' }, to: { nodeId: 'ld', port: 'in' }, delay: 1 },
    ],
    injections: [{ id: 'inj-loop', nodeId: 'lb', port: 'a', t: 0, re: 1, im: 0 }],
  };
}

/** 长延迟链网络：单个注入脉冲穿过一串延迟连线/相移器，空槽很多。 */
export function longDelayChainNetwork(): PulseNetwork {
  const now = Date.now();
  const nodes: PulseNode[] = [
    { id: 'c0', kind: 'phase', label: '相移 P0', x: 120, y: 260, phiDeg: 0 },
    { id: 'c1', kind: 'phase', label: '相移 P1', x: 360, y: 260, phiDeg: 30 },
    { id: 'cd', kind: 'detector', label: '链尾探测', x: 860, y: 260 },
  ];
  const wires: PulseWire[] = [
    { id: 'cw-0', from: { nodeId: 'c0', port: 'out' }, to: { nodeId: 'c1', port: 'in' }, delay: 6 },
    { id: 'cw-1', from: { nodeId: 'c1', port: 'out' }, to: { nodeId: 'cd', port: 'in' }, delay: 8 },
  ];
  const injections: PulseInjection[] = [
    { id: 'inj-chain', nodeId: 'c0', port: 'in', t: 0, re: 1, im: 0 },
  ];
  return {
    id: 'long-chain-network',
    name: '长延迟链（大量空槽）',
    createdAt: now,
    updatedAt: now,
    nodes,
    wires,
    injections,
  };
}

export interface PulsePreset {
  key: string;
  title: string;
  description: string;
  /** 建议最大时槽 T */
  T: number;
  build: () => PulseNetwork;
}

export const PULSE_PRESETS: PulsePreset[] = [
  {
    key: 'mz-zero',
    title: 'MZ 干涉 · 双相 0（消光）',
    description: '首分束器输入 1、另一口 0；两支等长延迟到第二分束器，相位都 0：D1 恒 0、D2 汇合槽为 1。',
    T: 8,
    build: () => machZehnderNetwork({ phiUpperDeg: 0, phiLowerDeg: 0 }),
  },
  {
    key: 'mz-pi',
    title: 'MZ 干涉 · 一支乘 -1（互换）',
    description: '下臂相移 180°（exp(iπ)=-1），两个探测端的亮暗互换，总能量仍为 1。',
    T: 8,
    build: () => machZehnderNetwork({ phiUpperDeg: 0, phiLowerDeg: 180 }),
  },
  {
    key: 'mz-delay',
    title: 'MZ · 一支延后一槽（错开）',
    description: '下臂延迟多 1 槽，两臂脉冲在不同槽到达第二分束器，每槽不再同槽消光，能量仍守恒。',
    T: 10,
    build: () => machZehnderNetwork({ phiUpperDeg: 0, phiLowerDeg: 0, extraDelayLower: 1 }),
  },
  {
    key: 'loop',
    title: '短延迟回环（连续时槽有光）',
    description: '分束器一个输出经 1 槽延迟反馈到另一入端，脉冲在环内逐槽衰减并持续从探测端流出。',
    T: 24,
    build: () => loopNetwork(),
  },
  {
    key: 'long-chain',
    title: '长延迟链（空槽扫描）',
    description: '两段 6/8 槽延迟连线串联相移器，脉冲长时间在缓冲中，扫描器会访问大量空槽。',
    T: 20,
    build: () => longDelayChainNetwork(),
  },
];
