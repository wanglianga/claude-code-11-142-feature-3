import { describe, expect, it } from 'vitest';
import { PulseRun, cAbs2 } from './engine';
import {
  ENERGY_TOL,
  machZehnderNetwork,
  loopNetwork,
  longDelayChainNetwork,
  validatePulseNetwork,
  injectableInputPorts,
  pulseSignature,
} from './network';
import { buildCurveRecord, buildPulseBundle, parsePulseBundle, replayPulseBundle } from './export';
import type { PulseNetwork } from './types';

function runTo(net: PulseNetwork, T: number, phaseEvents: PulseRun['config']['phaseEvents'] = []) {
  const run = new PulseRun(net, { T, phaseEvents });
  run.runToEnd();
  return run;
}

/** 逐步推进并在每个前沿检查能量分区恒等式 */
function expectPerStepConservation(net: PulseNetwork, T: number): PulseRun {
  const run = new PulseRun(net, { T, phaseEvents: [] });
  for (let t = 0; t <= T; t++) {
    const f = run.step();
    expect(f, `槽 ${t} 应产生帧`).not.toBeNull();
    const l = run.ledger();
    expect(l.conservationGap, `槽 ${t} 前沿守恒差 ${l.conservationGap}`).toBeLessThanOrEqual(ENERGY_TOL);
    expect(l.maxAbsGap).toBeLessThanOrEqual(ENERGY_TOL);
  }
  expect(run.step()).toBeNull(); // T 之外不再处理
  return run;
}

describe('题面基准：马赫-曾德尔离散脉冲干涉', () => {
  it('双相 0、等长延迟：汇合槽 D1 强度 0、D2 强度 1，总能量守恒', () => {
    const net = machZehnderNetwork({ phiUpperDeg: 0, phiLowerDeg: 0 });
    const v = validatePulseNetwork(net);
    expect(v.ok, v.errors.join('; ')).toBe(true);

    const run = runTo(net, 8);
    const l = run.ledger();
    // 脉冲恰在 t=3 到达两个探测端（两跳各 1 槽 + 探测线 1 槽）
    const d1At3 = run.frames[3].detector.det1;
    const d2At3 = run.frames[3].detector.det2;
    expect(d1At3).toBeLessThan(1e-20); // 同槽相消
    expect(d2At3).toBeCloseTo(1, 12); // 同槽相长
    expect(run.detectorSeries('det1').reduce((a, b) => a + b, 0)).toBeLessThan(1e-20);
    expect(l.perDetector.det2).toBeCloseTo(1, 10);
    expect(l.detected).toBeCloseTo(1, 10);
    expect(l.left).toBe(0);
    expect(l.inFlight).toBeCloseTo(0, 12);
    expect(l.conservationGap).toBeLessThanOrEqual(ENERGY_TOL);
    expect(l.ok).toBe(true);
    // 空槽被扫描记录：T=8 时只有 t=0..3 附近有活动
    expect(run.stats.slotsVisited).toBe(9);
    expect(run.stats.emptySlotVisits).toBeGreaterThanOrEqual(4);
    expect(run.stats.deviceProcessCalls).toBe(6 * 9); // 6 器件 × 9 槽，每器件每槽一次
  });

  it('一支乘 -1（下臂 φ=180°）：两探测端亮暗互换', () => {
    const net = machZehnderNetwork({ phiLowerDeg: 180 });
    const run = runTo(net, 8);
    const l = run.ledger();
    expect(run.frames[3].detector.det1).toBeCloseTo(1, 8); // 原暗口变亮
    expect(run.frames[3].detector.det2).toBeLessThan(1e-18); // 原亮口变暗
    expect(l.perDetector.det1).toBeCloseTo(1, 8);
    expect(l.perDetector.det2).toBeLessThan(1e-18);
    expect(l.detected).toBeCloseTo(1, 8);
    expect(l.conservationGap).toBeLessThanOrEqual(ENERGY_TOL);
  });

  it('一支延后一槽：每槽不再同槽消光，两个探测端各得两个 0.25 峰，总能量仍守恒', () => {
    const net = machZehnderNetwork({ extraDelayLower: 1 });
    const run = runTo(net, 10);
    const l = run.ledger();
    // 第二分束器在任何槽都不会同时收到两支非零脉冲
    for (const f of run.frames) {
      const bs2 = f.devices.bs2;
      const a = cAbs2(bs2.inputs.a);
      const b = cAbs2(bs2.inputs.b);
      expect(a > 1e-24 && b > 1e-24, `t=${f.t} 两臂不应同槽汇合`).toBe(false);
    }
    const s1 = run.detectorSeries('det1');
    const s2 = run.detectorSeries('det2');
    const peaks1 = s1.filter((x) => x > 0.1);
    const peaks2 = s2.filter((x) => x > 0.1);
    expect(peaks1).toHaveLength(2);
    expect(peaks2).toHaveLength(2);
    for (const p of [...peaks1, ...peaks2]) expect(p).toBeCloseTo(0.25, 9);
    expect(l.perDetector.det1).toBeCloseTo(0.5, 9);
    expect(l.perDetector.det2).toBeCloseTo(0.5, 9);
    expect(l.detected).toBeCloseTo(1, 9);
    expect(l.conservationGap).toBeLessThanOrEqual(ENERGY_TOL);
  });

  it('截止正好到达：T=3 包含到达槽即测到 1；推进到 t=2 前沿时能量在环内（在途）而非吸收损失', () => {
    const net = machZehnderNetwork();
    const atT3 = runTo(net, 3);
    expect(atT3.frames).toHaveLength(4);
    expect(atT3.frames[3].detector.det2).toBeCloseTo(1, 12);
    expect(atT3.ledger().detected).toBeCloseTo(1, 12);

    // 同一运行 T=3：手动推进完 t=0..2 后停在 t=3 之前
    const run = new PulseRun(machZehnderNetwork(), { T: 3, phaseEvents: [] });
    run.step(); run.step(); run.step();
    expect(run.nextSlot).toBe(3);
    const l2 = run.ledger();
    expect(l2.detected).toBe(0);
    expect(l2.inFlight).toBeCloseTo(1, 12); // bs2 在 t=2 的相长脉冲躺在探测线环中，t=3 交付
    expect(l2.injectionBaseT).toBeCloseTo(1, 12);
    expect(l2.conservationGap).toBeLessThanOrEqual(ENERGY_TOL);
    // 推进最后一个槽 t=3：能量被探测而不是丢失
    const f3 = run.step();
    expect(f3?.t).toBe(3);
    expect(run.ledger().detected).toBeCloseTo(1, 12);
    expect(run.ledger().inFlight).toBeCloseTo(0, 10);
    expect(run.step()).toBeNull();
  });
});

describe('注入合并与能量基数', () => {
  it('同端同槽多条注入先相加：(1,0)+(0,1) => |1+i|²=2，且记录合并工作', () => {
    const net: PulseNetwork = {
      id: 'merge-net',
      name: '合并注入',
      createdAt: 1,
      updatedAt: 1,
      nodes: [{ id: 'd', kind: 'detector', label: 'D', x: 200, y: 200 }],
      wires: [],
      injections: [
        { id: 'i1', nodeId: 'd', port: 'in', t: 0, re: 1, im: 0 },
        { id: 'i2', nodeId: 'd', port: 'in', t: 0, re: 0, im: 1 },
        { id: 'i3', nodeId: 'd', port: 'in', t: 0, re: 0, im: -1 },
      ],
    };
    const run = runTo(net, 0);
    expect(run.frames[0].detector.d).toBeCloseTo(1, 12); // 1 + i - i = 1
    const l = run.ledger();
    expect(l.injectionBaseT).toBeCloseTo(1, 12);
    expect(l.detected).toBeCloseTo(1, 12);
    expect(run.stats.mergeOps).toBe(2); // 3 条合并为 1 组 => 2 次相加
    expect(l.conservationGap).toBeLessThanOrEqual(ENERGY_TOL);
  });

  it('不同槽注入分别传播；未来 t>T 注入另列，不计入已进入能量', () => {
    const makeNet = (): PulseNetwork => ({
      id: 'multi-t',
      name: '多槽注入',
      createdAt: 1,
      updatedAt: 1,
      nodes: [
        { id: 'p', kind: 'phase', label: 'P', x: 100, y: 200, phiDeg: 0 },
        { id: 'd', kind: 'detector', label: 'D', x: 500, y: 200 },
      ],
      wires: [{ id: 'w', from: { nodeId: 'p', port: 'out' }, to: { nodeId: 'd', port: 'in' }, delay: 2 }],
      injections: [
        { id: 'i0', nodeId: 'p', port: 'in', t: 0, re: 1, im: 0 },
        { id: 'i5', nodeId: 'p', port: 'in', t: 5, re: 1, im: 0 },
        { id: 'i9', nodeId: 'p', port: 'in', t: 9, re: 1, im: 0 },
      ],
    });

    // T=3：只有 t=0 注入属于本次基数；t=5、t=9 列为截止外未来注入
    const early = runTo(makeNet(), 3);
    const l = early.ledger();
    expect(l.injectionBaseT).toBeCloseTo(1, 12);
    expect(l.injectionBeyondT).toBeCloseTo(2, 12);
    expect(l.detected).toBeCloseTo(1, 12); // t=0 脉冲经 d=2 在 t=2 到达
    expect(l.inFlight).toBeCloseTo(0, 12);
    expect(l.conservationGap).toBeLessThanOrEqual(ENERGY_TOL);

    // T=10：三个脉冲分别在 t=2、t=7 到达探测；t=9 脉冲 t=11 才到，留在环内
    const full = expectPerStepConservation(makeNet(), 10);
    const l2 = full.ledger();
    expect(l2.detected).toBeCloseTo(2, 10);
    expect(l2.inFlight).toBeCloseTo(1, 10);
    expect(l2.injectionBaseT).toBeCloseTo(3, 12);
    expect(l2.injectionBeyondT).toBe(0);
  });

  it('空输入网络：全零曲线、全空槽、守恒差 0', () => {
    const net = machZehnderNetwork();
    net.injections = [];
    const v = validatePulseNetwork(net);
    expect(v.ok).toBe(true);
    const run = runTo(net, 5);
    for (const f of run.frames) {
      expect(Object.values(f.detector).every((x) => x === 0)).toBe(true);
      expect(f.stats.empty).toBe(true);
    }
    const l = run.ledger();
    expect(l.detected).toBe(0);
    expect(l.left).toBe(0);
    expect(l.inFlight).toBe(0);
    expect(l.injectionBaseT).toBe(0);
    expect(l.conservationGap).toBe(0);
    expect(run.stats.emptySlotVisits).toBe(6);
  });
});

describe('回环与长延迟', () => {
  it('短延迟 1 槽回环：大量连续时槽有光，强度按 2^-t 衰减，能量分区守恒', () => {
    const net = loopNetwork();
    expect(validatePulseNetwork(net).ok).toBe(true); // 有环也合法
    const run = expectPerStepConservation(net, 24);
    const s = run.detectorSeries('ld');
    // t>=1 每槽都有非零输出（几何衰减）
    for (let t = 1; t <= 24; t++) {
      expect(s[t], `t=${t} 回环应仍有光`).toBeGreaterThan(1e-10);
      expect(s[t]).toBeCloseTo(2 ** -t, 9);
    }
    expect(run.stats.emptySlotVisits).toBe(0);
    expect(run.stats.queuePushes).toBe(2 * 25); // 两条线每槽各写一次
    expect(run.stats.queueDeliveries).toBe(2 * 25);
    const l = run.ledger();
    expect(l.detected).toBeCloseTo(1 - 2 ** -24, 10);
    expect(l.inFlight).toBeCloseTo(2 ** -24, 10); // 尾部仍在环内，不是吸收
    expect(l.detected + l.inFlight).toBeCloseTo(1, 9);
    expect(l.conservationGap).toBeLessThanOrEqual(ENERGY_TOL);
  });

  it('长延迟链：大量空槽访问；截止在到达前 => 在途；截止正好到达 => 已探测', () => {
    const net = longDelayChainNetwork();
    const runBefore = runTo(net, 13); // 脉冲 t=6 过相移器后进入 d=8 线，t=14 到探测
    expect(runBefore.frames[14]).toBeUndefined();
    expect(runBefore.ledger().detected).toBe(0);
    expect(runBefore.ledger().inFlight).toBeCloseTo(1, 12);
    // 14 槽中仅 t=0（注入/相移）与 t=6（到达 c1）有活动 => 12 个空槽访问
    expect(runBefore.stats.emptySlotVisits).toBe(12);
    expect(runBefore.stats.slotsVisited).toBe(14);

    const runAt = runTo(net, 14);
    expect(runAt.frames[14].detector.cd).toBeCloseTo(1, 12); // φ=30 只改相位不改强度
    expect(runAt.ledger().detected).toBeCloseTo(1, 12);
    expect(runAt.ledger().inFlight).toBeCloseTo(0, 10);
    expect(runAt.ledger().conservationGap).toBeLessThanOrEqual(ENERGY_TOL);
    // 缓冲容量 = 6 + 8 = 14
    expect(runAt.stats.wireBufferCapacity).toBe(14);
  });
});

describe('校验与约束', () => {
  it('拒绝向已有上游连线的入端注入（含回环反馈端口）', () => {
    const net = loopNetwork();
    net.injections.push({ id: 'bad', nodeId: 'lb', port: 'b', t: 0, re: 1, im: 0 });
    const v = validatePulseNetwork(net);
    expect(v.ok).toBe(false);
    expect(v.errors.join(' ')).toContain('已有上游连线');
  });

  it('入端/出端超过一条连线、延迟非正整数都报错', () => {
    // 给 bs2.a 再补一条来自 bs1.o2 的线：bs2.a 入端双连、bs1.o2 出端双连
    const net2 = machZehnderNetwork();
    net2.wires.push({
      id: 'dup-a',
      from: { nodeId: 'bs1', port: 'o2' },
      to: { nodeId: 'bs2', port: 'a' },
      delay: 1,
    });
    const v2 = validatePulseNetwork(net2);
    expect(v2.ok).toBe(false);
    expect(v2.errors.join(' ')).toContain('入端');
    expect(v2.errors.join(' ')).toContain('出端');

    const net3 = machZehnderNetwork();
    net3.wires[0].delay = 0;
    expect(validatePulseNetwork(net3).errors.join(' ')).toContain('正整数');

    const net4 = machZehnderNetwork();
    net4.wires[0].delay = 1.5;
    expect(validatePulseNetwork(net4).ok).toBe(false);
  });

  it('分支必须用分束器：一个输出接两条线被拒绝', () => {
    const net = machZehnderNetwork();
    net.wires.push({
      id: 'fork',
      from: { nodeId: 'bs1', port: 'o1' },
      to: { nodeId: 'det1', port: 'in' },
      delay: 1,
    });
    const v = validatePulseNetwork(net);
    expect(v.ok).toBe(false);
    expect(v.errors.join(' ')).toContain('出端最多一条');
  });

  it('injectableInputPorts 只列出无上游连线的输入端口', () => {
    const ports = injectableInputPorts(machZehnderNetwork());
    const keys = ports.map((p) => `${p.nodeId}.${p.port}`).sort();
    // bs1.a（注入用）、bs1.b 悬空；其余输入均有连线
    expect(keys).toEqual(['bs1.a', 'bs1.b']);
  });

  it('内容签名对定义变化敏感', () => {
    const a = machZehnderNetwork();
    const b = machZehnderNetwork();
    expect(pulseSignature(a)).toBe(pulseSignature(b));
    b.wires[0].delay = 3;
    expect(pulseSignature(a)).not.toBe(pulseSignature(b));
  });
});

describe('运行中换相位与序列化重放', () => {
  it('在 t=0 后、脉冲到达相移器前把下臂改为 180°，后续曲线与预置 φ=180 一致', () => {
    const net = machZehnderNetwork({ phiLowerDeg: 0 });
    const run = new PulseRun(net, { T: 8, phaseEvents: [] });
    run.step(); // 只处理 t=0（bs1），nextSlot=1
    const ev = run.applyPhaseChange('ps2', 180);
    expect(ev?.atSlot).toBe(1);
    run.runToEnd();
    expect(run.frames[3].detector.det1).toBeCloseTo(1, 8);
    expect(run.frames[3].detector.det2).toBeLessThan(1e-18);
    // 同一前沿重复编辑合并为一个事件、取最后值
    const run2 = new PulseRun(machZehnderNetwork({ phiLowerDeg: 0 }), { T: 8, phaseEvents: [] });
    run2.step();
    run2.applyPhaseChange('ps2', 90);
    const coalesced = run2.applyPhaseChange('ps2', 180);
    expect(coalesced?.atSlot).toBe(1);
    expect(run2.config.phaseEvents.filter((e) => e.nodeId === 'ps2' && e.atSlot === 1)).toHaveLength(1);
    expect(run2.config.phaseEvents[0].phiDeg).toBe(180);
  });

  it('运行记录序列化→恢复→继续，与一次跑完的曲线和台账一致', () => {
    const net = machZehnderNetwork();
    const run = new PulseRun(net, { T: 8, phaseEvents: [] });
    run.step();
    run.step();
    run.step(); // 已处理 0..2，停在 t=3 之前
    const rec = run.toRecord('paused');
    const restored = PulseRun.restore(rec);
    expect(restored.nextSlot).toBe(3);
    restored.runToEnd();
    const full = runTo(machZehnderNetwork(), 8);
    expect(restored.frames.map((f) => f.detector)).toEqual(full.frames.map((f) => f.detector));
    expect(restored.ledger().detected).toBeCloseTo(full.ledger().detected, 12);
    // 恢复后继续单步已无槽（T=8 已跑完）
    expect(restored.step()).toBeNull();
  });

  it('导出 JSON 包可解析、可仅凭定义重放，确认曲线由传播帧生成', () => {
    const net = machZehnderNetwork();
    const run = runTo(net, 8);
    const curve = buildCurveRecord(net, run, 'MZ 确认曲线');
    const bundle = buildPulseBundle(net, run.toRecord('done'), [curve], 123);
    const text = JSON.stringify(bundle);
    const parsed = parsePulseBundle(text);
    expect(parsed.format).toBe('pulse-coherent-network');
    const replay = replayPulseBundle(parsed);
    expect(replay.frames[3].detector.det2).toBeCloseTo(1, 12);
    expect(replay.ledger().ok).toBe(true);
    expect(curve.detectors.find((d) => d.nodeId === 'det2')!.values[3]).toBeCloseTo(1, 12);
    expect(curve.ledger.conservationGap).toBeLessThanOrEqual(ENERGY_TOL);
    // 坏文件给出中文错误
    expect(() => parsePulseBundle('{"format":"nope"}')).toThrow(/不是相干脉冲网络/);
    expect(() => parsePulseBundle('not json')).toThrow(/JSON 解析失败/);
  });

  it('曲线记录含每个探测端完整时间序列且长度 = 帧数', () => {
    const run = runTo(loopNetwork(), 12);
    const curve = buildCurveRecord(loopNetwork(), run, 'loop');
    expect(curve.detectors).toHaveLength(1);
    expect(curve.detectors[0].values).toHaveLength(13);
    expect(curve.detectors[0].values[1]).toBeCloseTo(0.5, 12);
  });
});
