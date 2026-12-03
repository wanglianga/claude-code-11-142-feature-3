/**
 * 离散相干脉冲网络 —— 数据模型。
 *
 * 核心约定（严格按题面）：
 * - 每个端口在每个整数时槽 t 的状态是一个复振幅 Cpx；
 * - 分束器对同槽输入 a、b 输出 (a + i b)/√2 与 (i a + b)/√2（酉变换，保能量）；
 * - 相移器对单路输入乘 exp(iφ)；
 * - 连线携带正整数时槽延迟 d：t 槽从输出端写出的振幅在 t+d 槽到达输入端；
 * - 每个输入端口最多一条入线、每个输出端口最多一条出线；分支必须经分束器；
 * - 未连接输入按 0；未连接输出视为离开网络的能量；
 * - 注入只能落在“没有上游连线”的输入端口，同端同槽的多条注入先复振幅相加。
 */

/** 复振幅（实部 + 虚部，纯数据以便 JSON / IndexedDB 序列化） */
export interface Cpx {
  re: number;
  im: number;
}

export type PulseNodeKind = 'bs' | 'phase' | 'detector';

/** 网络器件：分束器（双入双出）、单路相移器、探测端（单入无出） */
export interface PulseNode {
  id: string;
  kind: PulseNodeKind;
  label: string;
  /** SVG 画布坐标（节点中心） */
  x: number;
  y: number;
  /** 仅 phase：相移角（度），处理时乘 exp(i·phiDeg·π/180) */
  phiDeg?: number;
}

/** 端口引用：节点 id + 端口 id（bs: a/b/o1/o2；phase/detector: in/out） */
export interface PortRef {
  nodeId: string;
  port: string;
}

/** 延迟连线：从某器件输出端到某器件输入端，delay 为正整数时槽 */
export interface PulseWire {
  id: string;
  from: PortRef;
  to: PortRef;
  delay: number;
}

/** 一条脉冲注入：在 nodeId 的输入端口 port、时槽 t 注入复振幅 (re, im) */
export interface PulseInjection {
  id: string;
  nodeId: string;
  port: string;
  t: number;
  re: number;
  im: number;
}

/** 网络定义（可编辑、独立持久化） */
export interface PulseNetwork {
  id: string;
  name: string;
  nodes: PulseNode[];
  wires: PulseWire[];
  injections: PulseInjection[];
  createdAt: number;
  updatedAt: number;
}

/** 运行中换相位事件：在 atSlot 槽处理前把 nodeId 的相位改为 phiDeg（重放依据） */
export interface PhaseEvent {
  id: string;
  atSlot: number;
  nodeId: string;
  phiDeg: number;
}

/** 一次运行的配置：最大时槽 T（只处理 0..T，含端点）与运行中相位事件 */
export interface PulseRunConfig {
  T: number;
  phaseEvents: PhaseEvent[];
}

/** 单个器件在某槽的输入/输出快照（用于选槽查看器件输入输出） */
export interface DeviceFrame {
  nodeId: string;
  kind: PulseNodeKind;
  /** phase 器件本槽实际生效的相位（度）；其它器件为 null */
  phiDeg: number | null;
  inputs: Record<string, Cpx>;
  outputs: Record<string, Cpx>;
  /** detector 本槽读到的总振幅模平方 |A|² */
  intensity?: number;
}

/** 单槽工作计数（空槽访问 / 器件处理 / 排队 / 合并） */
export interface SlotStats {
  /** 本槽所有端口均无非零振幅且无注入 */
  empty: boolean;
  /** 本槽实际调用处理的器件数（每器件每槽恰好一次） */
  deviceCalls: number;
  /** 其中至少一个输入非零的器件数 */
  activeDevices: number;
  /** 本槽写入延迟环的样本数 */
  queuePushes: number;
  /** 本槽从延迟环读出交付的样本数 */
  queueDeliveries: number;
  /** 本槽按端口聚齐时的复振幅相加合并次数 */
  merges: number;
}

/** 一个时槽的完整传播记录（运行时槽数据，独立保存） */
export interface SlotFrame {
  t: number;
  /** 输入端口键 `${nodeId}::${port}` -> 本槽聚齐后的总复振幅 */
  portInputs: Record<string, Cpx>;
  /** 端口键 -> 本槽实际并入的注入复振幅（同端同槽已合并） */
  injected: Record<string, Cpx>;
  /** nodeId -> 器件本槽 IO */
  devices: Record<string, DeviceFrame>;
  /** detector nodeId -> 本槽强度 |A|² */
  detector: Record<string, number>;
  /** 输出端口键 -> 本槽经未连接输出离开网络的能量 |A|² */
  leftEnergy: Record<string, number>;
  stats: SlotStats;
}

/** 实现者选定扫描策略后的工作台账 */
export interface RunWorkStats {
  slotsVisited: number;
  emptySlotVisits: number;
  deviceProcessCalls: number;
  activeDeviceProcesses: number;
  queuePushes: number;
  queueDeliveries: number;
  mergeOps: number;
  /** 全部延迟环缓冲槽位之和（Σ delay） */
  wireBufferCapacity: number;
  /** 扫描过程中延迟环内非零样本数的峰值 */
  peakQueuedNonZero: number;
}

/** 能量账：已探测 / 已离开 / 在途 / 截止外未来注入，及守恒差 */
export interface PulseLedger {
  T: number;
  /** 下一个待处理槽（= 已记录帧数） */
  nextSlot: number;
  /** 已处理的最大槽；尚无帧时为 -1 */
  processedUpTo: number;
  /** 本次运行能量基数：0..T 内同端同槽合并后注入振幅模平方之和 */
  injectionBaseT: number;
  /** 其中槽位 <= processedUpTo、已经实际进入网络的注入能量 */
  injectionEntered: number;
  /** 槽位 > T 的未来注入能量（另列，不计入已进入能量） */
  injectionBeyondT: number;
  detected: number;
  left: number;
  inFlight: number;
  /** 当前前沿守恒差 |injectionEntered - detected - left - inFlight| */
  conservationGap: number;
  /** 逐槽检查中出现的最大守恒差 */
  maxAbsGap: number;
  /** conservationGap <= 1e-8 */
  ok: boolean;
  /** 各探测端累计强度 */
  perDetector: Record<string, number>;
  perDetectorLabel: Record<string, string>;
}

export type PulseRunStatus = 'ready' | 'paused' | 'running' | 'done';

/** 一次运行的持久化记录（运行时槽与工作台账分开保存） */
export interface PulseRunRecord {
  format: 'pulse-run';
  runId: string;
  networkId: string;
  networkName: string;
  /** 运行开始时的网络快照（相位为起始值；运行中换相位记录在 config.phaseEvents） */
  baseNetwork: PulseNetwork;
  config: PulseRunConfig;
  frames: SlotFrame[];
  stats: RunWorkStats;
  status: PulseRunStatus;
  createdAt: number;
  updatedAt: number;
}

/** 确认曲线记录（由复振幅传播生成的探测端时间曲线 + 能量账快照） */
export interface PulseCurveRecord {
  format: 'pulse-curve';
  id: string;
  networkId: string;
  networkName: string;
  runId: string;
  name: string;
  T: number;
  createdAt: number;
  /** 每个探测端一条强度曲线，values[t] = 第 t 槽 |A|² */
  detectors: { nodeId: string; label: string; values: number[] }[];
  ledger: PulseLedger;
  signature: string;
}

/** 可重放导出包：网络定义 + 运行配置/时槽 + 确认曲线 */
export interface PulseExportBundle {
  format: 'pulse-coherent-network';
  version: 1;
  exportedAt: number;
  network: PulseNetwork;
  config: PulseRunConfig;
  run: PulseRunRecord | null;
  curves: PulseCurveRecord[];
}
