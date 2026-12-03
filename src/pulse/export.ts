/**
 * 脉冲网络导出 / 导入 / 重放。
 * 导出包把三类数据分开携带：network（定义）、run（运行时槽与台账）、curves（确认曲线）。
 * 导入后可仅凭 network + config 确定性重放，复现全部曲线。
 */
import type {
  PulseCurveRecord,
  PulseExportBundle,
  PulseNetwork,
  PulseRunConfig,
  PulseRunRecord,
} from './types';
import { PulseRun } from './engine';
import { pulseSignature } from './network';

export const PULSE_BUNDLE_FORMAT = 'pulse-coherent-network';
export const PULSE_BUNDLE_VERSION = 1;

export function buildPulseBundle(
  network: PulseNetwork,
  run: PulseRunRecord | null,
  curves: PulseCurveRecord[],
  exportedAt: number = Date.now(),
): PulseExportBundle {
  const config: PulseRunConfig = run?.config ?? { T: 12, phaseEvents: [] };
  return {
    format: PULSE_BUNDLE_FORMAT,
    version: PULSE_BUNDLE_VERSION,
    exportedAt,
    network: structuredClone(network),
    config: structuredClone(config),
    run: run ? structuredClone(run) : null,
    curves: structuredClone(curves),
  };
}

/** 从当前运行生成确认曲线记录（曲线值直接取自逐槽传播帧） */
export function buildCurveRecord(
  network: PulseNetwork,
  run: PulseRun,
  name: string,
  now: number = Date.now(),
): PulseCurveRecord {
  const ledger = run.ledger();
  const detectors = network.nodes
    .filter((n) => n.kind === 'detector')
    .map((n) => ({
      nodeId: n.id,
      label: n.label,
      values: run.detectorSeries(n.id),
    }));
  return {
    format: 'pulse-curve',
    id: `pc_${Math.random().toString(36).slice(2, 10)}`,
    networkId: network.id,
    networkName: network.name,
    runId: run.runId,
    name,
    T: run.config.T,
    createdAt: now,
    detectors,
    ledger,
    signature: pulseSignature(network),
  };
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

/** 解析并基本校验导出包；不合法时抛出中文错误 */
export function parsePulseBundle(text: string): PulseExportBundle {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new Error(`JSON 解析失败：${(e as Error).message}`);
  }
  if (!isObj(data)) throw new Error('导出文件不是 JSON 对象');
  if (data.format !== PULSE_BUNDLE_FORMAT) {
    throw new Error(`不是相干脉冲网络导出文件（format=${String(data.format)}）`);
  }
  const network = data.network as unknown;
  if (!isObj(network) || !Array.isArray(network.nodes)) {
    throw new Error('导出包缺少有效的网络定义 network');
  }
  const net = network as unknown as PulseNetwork;
  if (!Array.isArray(net.wires) || !Array.isArray(net.injections)) {
    throw new Error('网络定义缺少 wires / injections 数组');
  }
  let config = isObj(data.config) ? (data.config as unknown as PulseRunConfig) : null;
  if (!config || !Number.isInteger(config.T) || config.T < 0) {
    const run = isObj(data.run) ? (data.run as unknown as PulseRunRecord) : null;
    const rc = run && isObj(run.config) ? run.config : null;
    if (!rc || !Number.isInteger(rc.T) || rc.T < 0) {
      throw new Error('导出包缺少合法的运行配置 T');
    }
    config = rc;
    data.config = rc;
  }
  if (!Array.isArray(data.curves)) data.curves = [];
  return data as unknown as PulseExportBundle;
}

/** 仅凭网络定义 + 配置（含相位事件）完整重放一次运行，返回新的运行实例 */
export function replayPulseBundle(bundle: PulseExportBundle): PulseRun {
  const config = bundle.run?.config ?? bundle.config;
  const run = new PulseRun(bundle.network, config);
  run.runToEnd();
  return run;
}
