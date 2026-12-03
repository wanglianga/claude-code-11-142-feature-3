/**
 * 离散相干脉冲网络模拟器（逐槽扫描 + 每线延迟环缓冲）。
 *
 * 调度不变量（每个时槽 t）：
 * 1. 先应用 t 槽生效的运行中相位事件；
 * 2. 聚齐该槽所有到达：每条连线从自己的 d 深延迟环读出 t 槽交付样本，
 *    同端同槽的多条注入已在计划中合并，到达值按端口键累加；
 * 3. 每个器件恰好处理一次（顺序无关：所有输入都来自更早槽写出的样本，
 *    因为每条连线延迟 d≥1，器件输出只能进入未来槽，有向回环不会零时自锁）；
 * 4. 输出路由：有连线 -> 写入该线延迟环（覆盖本槽已读出的槽位）；
 *    无连线 -> 计为离开网络的能量；探测端 -> 记录 |A|²。
 *
 * 能量分区恒等式（任意前沿 K）：
 *   已注入(≤K 合并基数) = 已探测 + 已离开 + 延迟环内在途能量
 * 完整跑到 T 时，注入基数只计 0..T；t>T 的注入另列“截止外尚未处理”。
 */
import type {
  Cpx,
  DeviceFrame,
  PhaseEvent,
  PulseLedger,
  PulseNetwork,
  PulseRunConfig,
  PulseRunRecord,
  RunWorkStats,
  SlotFrame,
  SlotStats,
} from './types';
import {
  ACTIVE_EPS2,
  ENERGY_TOL,
  SQRT2_INV,
  portKey,
  refKey,
} from './network';

// ---- 复振幅运算（显式实虚部，序列化与测试都方便） ----
export function cpx(re = 0, im = 0): Cpx {
  return { re, im };
}
export function cAdd(a: Cpx, b: Cpx): Cpx {
  return { re: a.re + b.re, im: a.im + b.im };
}
export function cMul(a: Cpx, b: Cpx): Cpx {
  return { re: a.re * b.re - a.im * b.im, im: a.re * b.im + a.im * b.re };
}
export function cScale(a: Cpx, s: number): Cpx {
  return { re: a.re * s, im: a.im * s };
}
export function cAbs2(a: Cpx): number {
  return a.re * a.re + a.im * a.im;
}
/** exp(i·phiDeg) */
export function phaseFactor(phiDeg: number): Cpx {
  const rad = (phiDeg * Math.PI) / 180;
  return { re: Math.cos(rad), im: Math.sin(rad) };
}

interface InjectionGroup {
  key: string;
  t: number;
  amp: Cpx;
  count: number;
}

const ZERO: Cpx = { re: 0, im: 0 };

export class PulseRun {
  readonly runId: string;
  /** 运行开始时的原始快照（永不被运行中相位修改），用于序列化/重放 */
  readonly baseNetwork: PulseNetwork;
  /** 工作网络：相位事件在对应槽生效时改写其 phase 节点 phiDeg */
  private net: PulseNetwork;
  readonly config: PulseRunConfig;

  frames: SlotFrame[] = [];
  status: 'ready' | 'paused' | 'running' | 'done' = 'paused';
  stats: RunWorkStats;

  /** 每条连线一个 d 深环：ring[t % d] 在 t 槽读出（t-d 槽写出的样本），随后被 t 槽输出覆盖 */
  private rings = new Map<string, Cpx[]>();
  /** 每个环槽当前是否非零（用于峰值统计） */
  private ringNonZero = new Map<string, number[]>();
  private wireByOut = new Map<string, PulseNetwork['wires'][number]>();
  private wireById = new Map<string, PulseNetwork['wires'][number]>();

  /** 按槽分组的已合并注入 */
  private injectionBySlot = new Map<number, InjectionGroup[]>();
  private injectionMergeCount = 0;
  /** 0..T 合并注入能量基数与 t>T 部分 */
  readonly injectionBaseT = 0;
  readonly injectionBeyondT = 0;

  // 累计能量量
  private injectedEntered = 0;
  private detectedTotal = 0;
  private leftTotal = 0;
  private inFlightEnergy = 0;
  private maxAbsGap = 0;
  private perDetector = new Map<string, number>();
  createdAt: number;
  updatedAt: number;

  constructor(network: PulseNetwork, config: PulseRunConfig, runId?: string, now?: number) {
    this.runId = runId ?? `pr_${Math.random().toString(36).slice(2, 10)}`;
    this.createdAt = now ?? Date.now();
    this.updatedAt = this.createdAt;
    this.baseNetwork = structuredClone(network);
    this.net = structuredClone(network);
    this.config = { T: Math.max(0, Math.floor(config.T)), phaseEvents: config.phaseEvents ?? [] };

    this.stats = {
      slotsVisited: 0,
      emptySlotVisits: 0,
      deviceProcessCalls: 0,
      activeDeviceProcesses: 0,
      queuePushes: 0,
      queueDeliveries: 0,
      mergeOps: 0,
      wireBufferCapacity: 0,
      peakQueuedNonZero: 0,
    };

    for (const w of this.net.wires) {
      const d = Math.max(1, Math.floor(w.delay));
      const ring: Cpx[] = Array.from({ length: d }, () => ({ ...ZERO }));
      this.rings.set(w.id, ring);
      this.ringNonZero.set(w.id, new Array<number>(d).fill(0));
      this.stats.wireBufferCapacity += d;
      this.wireById.set(w.id, w);
      this.wireByOut.set(refKey(w.from), w);
    }

    // 同端同槽注入先相加（合并工作在此记录）
    const groupMap = new Map<string, InjectionGroup>();
    for (const inj of this.net.injections) {
      const gk = `${portKey(inj.nodeId, inj.port)}@${inj.t}`;
      let g = groupMap.get(gk);
      if (!g) {
        g = { key: portKey(inj.nodeId, inj.port), t: inj.t, amp: { re: inj.re, im: inj.im }, count: 1 };
        groupMap.set(gk, g);
      } else {
        g.amp = cAdd(g.amp, { re: inj.re, im: inj.im });
        g.count += 1;
        this.injectionMergeCount += 1;
      }
    }
    for (const g of groupMap.values()) {
      const list = this.injectionBySlot.get(g.t) ?? [];
      list.push(g);
      this.injectionBySlot.set(g.t, list);
      const e = cAbs2(g.amp);
      if (g.t <= this.config.T) this.injectionBaseT += e;
      else this.injectionBeyondT += e;
    }
    this.stats.mergeOps = this.injectionMergeCount;
    this.perDetector = new Map(
      this.net.nodes.filter((n) => n.kind === 'detector').map((n) => [n.id, 0]),
    );
  }

  /** 下一个待处理槽 */
  get nextSlot(): number {
    return this.frames.length;
  }

  get isDone(): boolean {
    return this.frames.length > this.config.T;
  }

  /**
   * 运行中换相位：在“下一个待处理槽”生效；同一节点同一槽的多次编辑合并为最后值。
   * 已跑完（无未来槽）时返回 null，调用方应只更新网络定义。
   */
  applyPhaseChange(nodeId: string, phiDeg: number): PhaseEvent | null {
    if (this.isDone) return null;
    const atSlot = this.frames.length;
    const existing = this.config.phaseEvents.find((e) => e.nodeId === nodeId && e.atSlot === atSlot);
    if (existing) {
      existing.phiDeg = phiDeg;
      this.updatedAt = Date.now();
      return existing;
    }
    const ev: PhaseEvent = {
      id: `pe_${Math.random().toString(36).slice(2, 9)}`,
      atSlot,
      nodeId,
      phiDeg,
    };
    this.config.phaseEvents.push(ev);
    this.updatedAt = Date.now();
    return ev;
  }

  /** 处理单个时槽；若 0..T 已全部处理则返回 null */
  step(): SlotFrame | null {
    const t = this.frames.length;
    if (t > this.config.T) return null;

    // 1) 应用本槽相位事件
    for (const ev of this.config.phaseEvents) {
      if (ev.atSlot === t) {
        const node = this.net.nodes.find((n) => n.id === ev.nodeId);
        if (node && node.kind === 'phase') node.phiDeg = ev.phiDeg;
      }
    }

    const merges: number[] = [0];
    const portInputs: Record<string, Cpx> = {};
    const addInput = (key: string, amp: Cpx): void => {
      const cur = portInputs[key];
      if (!cur) portInputs[key] = { re: amp.re, im: amp.im };
      else {
        portInputs[key] = cAdd(cur, amp);
        merges[0] += 1;
      }
    };

    // 2a) 连线延迟环交付
    let deliveries = 0;
    let pushes = 0;
    for (const w of this.net.wires) {
      const ring = this.rings.get(w.id)!;
      const idx = t % ring.length;
      const sample = ring[idx];
      addInput(refKey(w.to), sample);
      deliveries += 1;
      this.stats.queueDeliveries += 1;
    }

    // 2b) 本槽注入（已合并）
    const injected: Record<string, Cpx> = {};
    const groups = this.injectionBySlot.get(t) ?? [];
    for (const g of groups) {
      injected[g.key] = { ...g.amp };
      addInput(g.key, g.amp);
      this.injectedEntered += cAbs2(g.amp);
    }
    this.stats.mergeOps += merges[0];

    // 空槽判定：聚齐后的任一输入端口有非零振幅，或本槽有注入
    let active = groups.length > 0;
    for (const k of Object.keys(portInputs)) {
      if (cAbs2(portInputs[k]) > ACTIVE_EPS2) {
        active = true;
        break;
      }
    }

    // 3) 每个器件处理一次
    const deviceFrames: Record<string, DeviceFrame> = {};
    let activeDevices = 0;
    for (const node of this.net.nodes) {
      const frame: DeviceFrame = { nodeId: node.id, kind: node.kind, phiDeg: null, inputs: {}, outputs: {} };
      const layoutInputs = node.kind === 'bs'
        ? [
            { port: 'a', v: portInputs[portKey(node.id, 'a')] ?? ZERO },
            { port: 'b', v: portInputs[portKey(node.id, 'b')] ?? ZERO },
          ]
        : [{ port: 'in', v: portInputs[portKey(node.id, 'in')] ?? ZERO }];
      let nodeActive = false;
      for (const { port, v } of layoutInputs) {
        frame.inputs[port] = { re: v.re, im: v.im };
        if (cAbs2(v) > ACTIVE_EPS2) nodeActive = true;
      }
      if (nodeActive) activeDevices += 1;

      if (node.kind === 'bs') {
        const a = frame.inputs.a;
        const b = frame.inputs.b;
        // o1 = (a + i b)/√2：i·b = (-b.im, b.re)
        frame.outputs.o1 = cScale(
          { re: a.re - b.im, im: a.im + b.re },
          SQRT2_INV,
        );
        // o2 = (i a + b)/√2：i·a = (-a.im, a.re)
        frame.outputs.o2 = cScale(
          { re: b.re - a.im, im: b.im + a.re },
          SQRT2_INV,
        );
      } else if (node.kind === 'phase') {
        const phi = node.phiDeg ?? 0;
        frame.phiDeg = phi;
        frame.outputs.out = cMul(frame.inputs.in, phaseFactor(phi));
      } else {
        // 探测端：读该端同槽总振幅模平方（路径强度不相加）
        const intensity = cAbs2(frame.inputs.in);
        frame.intensity = intensity;
        this.detectedTotal += intensity;
        this.perDetector.set(node.id, (this.perDetector.get(node.id) ?? 0) + intensity);
      }
      deviceFrames[node.id] = frame;
      this.stats.deviceProcessCalls += 1;
    }
    this.stats.activeDeviceProcesses += activeDevices;

    // 4) 输出路由：写环 / 记离开
    const leftEnergy: Record<string, number> = {};
    const detector: Record<string, number> = {};
    for (const node of this.net.nodes) {
      const df = deviceFrames[node.id];
      if (node.kind === 'detector') {
        detector[node.id] = df.intensity ?? 0;
        continue;
      }
      const outPorts = node.kind === 'bs' ? ['o1', 'o2'] : ['out'];
      for (const p of outPorts) {
        const amp = df.outputs[p];
        const outKey = portKey(node.id, p);
        const wire = this.wireByOut.get(outKey);
        if (wire) {
          const ring = this.rings.get(wire.id)!;
          const nz = this.ringNonZero.get(wire.id)!;
          const idx = t % ring.length;
          const old = ring[idx];
          this.inFlightEnergy += cAbs2(amp) - cAbs2(old);
          ring[idx] = { re: amp.re, im: amp.im };
          nz[idx] = cAbs2(amp) > ACTIVE_EPS2 ? 1 : 0;
          pushes += 1;
          this.stats.queuePushes += 1;
          let nzCount = 0;
          for (const f of nz) nzCount += f;
          if (nzCount > this.stats.peakQueuedNonZero) this.stats.peakQueuedNonZero = nzCount;
        } else {
          const e = cAbs2(amp);
          leftEnergy[outKey] = e;
          this.leftTotal += e;
        }
      }
    }

    const slotStats: SlotStats = {
      empty: !active,
      deviceCalls: this.net.nodes.length,
      activeDevices,
      queuePushes: pushes,
      queueDeliveries: deliveries,
      merges: merges[0],
    };
    const frame: SlotFrame = {
      t,
      portInputs: Object.fromEntries(
        Object.entries(portInputs).map(([k, v]) => [k, { re: v.re, im: v.im }]),
      ),
      injected,
      devices: deviceFrames,
      detector,
      leftEnergy,
      stats: slotStats,
    };
    this.frames.push(frame);
    this.stats.slotsVisited += 1;
    if (slotStats.empty) this.stats.emptySlotVisits += 1;
    this.updatedAt = Date.now();

    // 逐槽守恒差（用累计分区量）
    const gap = Math.abs(this.injectedEntered - this.detectedTotal - this.leftTotal - this.inFlightEnergy);
    if (gap > this.maxAbsGap) this.maxAbsGap = gap;

    return frame;
  }

  /** 连续处理到 T（或指定帧数），返回处理的帧数 */
  runToEnd(): number {
    let n = 0;
    while (this.step() !== null) n += 1;
    this.status = 'done';
    return n;
  }

  /** 恢复用：重放到已保存的帧数（确定性复现） */
  runToFrameCount(count: number): void {
    while (this.frames.length < count && this.frames.length <= this.config.T) {
      this.step();
    }
  }

  /** 探测端时间序列（values[t] 与 frames[t].detector 一致，由复振幅传播生成） */
  detectorSeries(nodeId: string): number[] {
    return this.frames.map((f) => f.detector[nodeId] ?? 0);
  }

  ledger(): PulseLedger {
    const gap = Math.abs(
      this.injectedEntered - this.detectedTotal - this.leftTotal - this.inFlightEnergy,
    );
    const perDetector: Record<string, number> = {};
    const perDetectorLabel: Record<string, string> = {};
    for (const n of this.net.nodes.filter((x) => x.kind === 'detector')) {
      perDetector[n.id] = this.perDetector.get(n.id) ?? 0;
      perDetectorLabel[n.id] = n.label;
    }
    return {
      T: this.config.T,
      nextSlot: this.frames.length,
      processedUpTo: this.frames.length - 1,
      injectionBaseT: this.injectionBaseT,
      injectionEntered: this.injectedEntered,
      injectionBeyondT: this.injectionBeyondT,
      detected: this.detectedTotal,
      left: this.leftTotal,
      inFlight: this.inFlightEnergy,
      conservationGap: gap,
      maxAbsGap: this.maxAbsGap,
      ok: gap <= ENERGY_TOL && this.maxAbsGap <= ENERGY_TOL,
      perDetector,
      perDetectorLabel,
    };
  }

  /** 序列化为可落盘 / 可导出的运行记录（frames 即运行时槽数据） */
  toRecord(status?: PulseRunRecord['status']): PulseRunRecord {
    return {
      format: 'pulse-run',
      runId: this.runId,
      networkId: this.baseNetwork.id,
      networkName: this.baseNetwork.name,
      baseNetwork: structuredClone(this.baseNetwork),
      config: structuredClone(this.config),
      frames: structuredClone(this.frames),
      stats: { ...this.stats },
      status: status ?? this.status,
      createdAt: this.createdAt,
      updatedAt: Date.now(),
    };
  }

  /** 从运行记录恢复：用 baseNetwork + config（含相位事件）确定性重放到已保存帧数 */
  static restore(rec: PulseRunRecord): PulseRun {
    const run = new PulseRun(rec.baseNetwork, rec.config, rec.runId, rec.createdAt);
    run.runToFrameCount(rec.frames.length);
    run.stats = { ...rec.stats };
    run.status = rec.status === 'done' ? 'done' : 'paused';
    run.updatedAt = rec.updatedAt;
    return run;
  }
}
