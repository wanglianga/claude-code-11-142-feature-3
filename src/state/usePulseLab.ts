/**
 * 离散相干脉冲网络的应用状态中枢。
 *
 * 三类数据分开持久化（src/pulse/db.ts）：
 * - networks 网络定义：布网 / 延迟 / 相位 / 注入，任何结构编辑立即落盘；
 * - runs     运行时槽：每次运行一个 PulseRunRecord（含逐槽帧、台账、相位事件）；
 * - curves   确认曲线：由传播帧生成的探测端时间序列快照。
 *
 * 关键隔离：运行持有启动时的网络深拷贝快照与自己的延迟环；改线等结构编辑只把
 * 当前运行标记为 stale，旧帧仍可查看，下一次单步/运行必然用新网络另建运行，
 * 旧到达绝不会串入新网络。相位是唯一允许“运行中生效”的参数：以 PhaseEvent
 * 记录在运行配置中，重放可复现。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  PulseCurveRecord,
  PulseInjection,
  PulseNetwork,
  PulseRunRecord,
  PulseWire,
  PortRef,
} from '../pulse/types';
import { PulseRun } from '../pulse/engine';
import {
  PULSE_PRESETS,
  createPulseNetwork,
  pulseId,
  validatePulseNetwork,
  type PulseValidation,
} from '../pulse/network';
import { buildCurveRecord, buildPulseBundle, parsePulseBundle } from '../pulse/export';
import {
  deletePulseCurve,
  deletePulseNetwork,
  deletePulseRun,
  getPulseMeta,
  getPulseNetwork,
  getPulseRun,
  listPulseCurves,
  listPulseNetworks,
  listPulseRuns,
  putPulseCurve,
  putPulseMeta,
  putPulseNetwork,
  putPulseRun,
  type PulseAppMeta,
} from '../pulse/db';
import { downloadText, readTextFile, safeFileName } from '../ui/download';

export type PulseSelection = { kind: 'node'; id: string } | { kind: 'wire'; id: string } | null;
export type ChartSource = { mode: 'run' } | { mode: 'curve'; id: string };

const DEFAULT_T = 8;

export function usePulseLab() {
  const [ready, setReady] = useState(false);
  const [networks, setNetworks] = useState<PulseNetwork[]>([]);
  const [network, setNetwork] = useState<PulseNetwork | null>(null);
  const [runs, setRuns] = useState<PulseRunRecord[]>([]);
  const [curves, setCurves] = useState<PulseCurveRecord[]>([]);
  const [T, setTState] = useState(DEFAULT_T);
  const [selection, setSelection] = useState<PulseSelection>(null);
  const [viewSlot, setViewSlot] = useState<number | null>(null);
  const [chartSource, setChartSource] = useState<ChartSource>({ mode: 'run' });
  const [playing, setPlaying] = useState(false);
  const [stale, setStale] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [, setTick] = useState(0);

  const runRef = useRef<PulseRun | null>(null);
  const staleRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const metaRef = useRef<PulseAppMeta>({
    key: 'pulse-app',
    currentNetworkId: null,
    currentRunId: null,
    T: DEFAULT_T,
  });

  const validation: PulseValidation | null = useMemo(
    () => (network ? validatePulseNetwork(network) : null),
    [network],
  );

  const bump = useCallback(() => setTick((t) => t + 1), []);

  const notify = useCallback((msg: string) => {
    setNotice(msg);
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => setNotice(null), 4200);
  }, []);

  const stopTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const persistMeta = useCallback(async (patch?: Partial<PulseAppMeta>) => {
    metaRef.current = { ...metaRef.current, ...patch };
    await putPulseMeta(metaRef.current);
  }, []);

  const refreshRuns = useCallback(async (networkId: string) => {
    const list = await listPulseRuns(networkId);
    list.sort((a, b) => b.updatedAt - a.updatedAt);
    setRuns(list);
  }, []);

  const refreshCurves = useCallback(async (networkId: string) => {
    const list = await listPulseCurves(networkId);
    list.sort((a, b) => b.createdAt - a.createdAt);
    setCurves(list);
  }, []);

  const persistRun = useCallback(async (status?: PulseRunRecord['status']) => {
    const run = runRef.current;
    if (!run) return;
    const rec = run.toRecord(status ?? run.status);
    await putPulseRun(rec);
    await persistMeta({ currentRunId: rec.runId });
  }, [persistMeta]);

  // ---- 初始加载：无网络则播种题面 MZ 示例 ----
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const meta = await getPulseMeta();
      metaRef.current = meta;
      setTState(meta.T && meta.T >= 0 ? meta.T : DEFAULT_T);
      let all = await listPulseNetworks();
      let current: PulseNetwork | undefined;
      if (meta.currentNetworkId) current = all.find((n) => n.id === meta.currentNetworkId);
      if (!current) current = all[0];
      if (!current) {
        const seed = PULSE_PRESETS[0].build();
        seed.id = pulseId('pn');
        seed.name = '马赫-曾德尔相干脉冲干涉仪';
        seed.createdAt = Date.now();
        seed.updatedAt = Date.now();
        await putPulseNetwork(seed);
        all = [seed];
        current = seed;
        await putPulseMeta({ key: 'pulse-app', currentNetworkId: seed.id, currentRunId: null, T: PULSE_PRESETS[0].T });
        metaRef.current = { key: 'pulse-app', currentNetworkId: seed.id, currentRunId: null, T: PULSE_PRESETS[0].T };
        setTState(PULSE_PRESETS[0].T);
      }
      if (cancelled) return;
      setNetworks(all.sort((a, b) => b.updatedAt - a.updatedAt));
      setNetwork(current);
      await refreshRuns(current.id);
      await refreshCurves(current.id);
      // 恢复上次运行（确定性重放到已保存帧数）
      if (meta.currentRunId) {
        const rec = await listPulseRuns(current.id).then((l) => l.find((r) => r.runId === meta.currentRunId));
        if (rec) {
          const restored = PulseRun.restore(rec);
          runRef.current = restored;
          setViewSlot(restored.frames.length - 1);
        }
      }
      setReady(true);
    })();
    return () => {
      cancelled = true;
      stopTimer();
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    };
  }, [refreshCurves, refreshRuns, stopTimer]);

  // ---- 网络文档提交与结构变更标记 ----
  const commitNetwork = useCallback(
    (next: PulseNetwork) => {
      next.updatedAt = Date.now();
      setNetwork(next);
      setNetworks((prev) => {
        const idx = prev.findIndex((n) => n.id === next.id);
        const copy = [...prev];
        if (idx >= 0) copy[idx] = next;
        else copy.push(next);
        return copy.sort((a, b) => b.updatedAt - a.updatedAt);
      });
      void putPulseNetwork(next);
      void persistMeta({ currentNetworkId: next.id });
    },
    [persistMeta],
  );

  /** 结构编辑：当前运行快照与新定义不一致，旧帧保留、新运行另建 */
  const markStructuralChange = useCallback(() => {
    if (runRef.current) {
      staleRef.current = true;
      setStale(true);
      setPlaying(false);
      stopTimer();
    }
  }, [stopTimer]);

  /**
   * 提交一次网络文档编辑。structural=true 表示改变传播结构/参数
   * （拓扑、延迟、注入），当前运行快照与之不符：标记 stale、暂停自动推进，
   * 旧帧保留可查，下一次运行必然用新网络另建，旧到达不串入新网络。
   * 相位是唯一允许“运行中生效”的传播参数（走 PhaseEvent）；
   * 节点坐标/名称等纯展示编辑不使运行失效。
   */
  const mutateNetwork = useCallback(
    (updater: (draft: PulseNetwork) => void, structural = false) => {
      if (!network) return;
      const draft = structuredClone(network);
      updater(draft);
      commitNetwork(draft);
      if (structural) markStructuralChange();
    },
    [network, commitNetwork, markStructuralChange],
  );

  // ---- 网络级动作 ----
  const newNetwork = useCallback(() => {
    stopTimer();
    setPlaying(false);
    const net = createPulseNetwork('空白脉冲网络');
    runRef.current = null;
    staleRef.current = false;
    setStale(false);
    setSelection(null);
    setViewSlot(null);
    setChartSource({ mode: 'run' });
    setRuns([]);
    setCurves([]);
    commitNetwork(net);
    void persistMeta({ currentNetworkId: net.id, currentRunId: null });
  }, [commitNetwork, persistMeta, stopTimer]);

  const openNetwork = useCallback(
    async (id: string) => {
      const rec = await getPulseNetwork(id);
      if (!rec) return;
      stopTimer();
      setPlaying(false);
      runRef.current = null;
      staleRef.current = false;
      setStale(false);
      setSelection(null);
      setChartSource({ mode: 'run' });
      setNetwork(rec);
      setNetworks((prev) => (prev.some((n) => n.id === id) ? prev : [rec, ...prev]));
      await persistMeta({ currentNetworkId: id, currentRunId: null });
      await refreshRuns(id);
      await refreshCurves(id);
      const list = await listPulseRuns(id);
      const latest = list.sort((a, b) => b.updatedAt - a.updatedAt)[0];
      if (latest) {
        runRef.current = PulseRun.restore(latest);
        setViewSlot(runRef.current.frames.length - 1);
        await persistMeta({ currentRunId: latest.runId });
      } else {
        setViewSlot(null);
      }
      bump();
    },
    [bump, persistMeta, refreshCurves, refreshRuns, stopTimer],
  );

  const removeNetwork = useCallback(
    async (id: string) => {
      await deletePulseNetwork(id);
      const remain = await listPulseNetworks();
      setNetworks(remain.sort((a, b) => b.updatedAt - a.updatedAt));
      if (network?.id === id) {
        stopTimer();
        runRef.current = null;
        const fallback = remain[0] ?? null;
        if (fallback) {
          await openNetwork(fallback.id);
        } else {
          const seed = createPulseNetwork('空白脉冲网络');
          await putPulseNetwork(seed);
          setNetworks([seed]);
          setNetwork(seed);
          setRuns([]);
          setCurves([]);
          setViewSlot(null);
          await persistMeta({ currentNetworkId: seed.id, currentRunId: null });
        }
      }
    },
    [network, openNetwork, persistMeta, stopTimer],
  );

  const loadPreset = useCallback(
    (key: string) => {
      const preset = PULSE_PRESETS.find((p) => p.key === key);
      if (!preset) return;
      const net = preset.build();
      net.id = pulseId('pn');
      net.name = preset.title;
      net.createdAt = Date.now();
      net.updatedAt = Date.now();
      stopTimer();
      setPlaying(false);
      runRef.current = null;
      staleRef.current = false;
      setStale(false);
      setSelection(null);
      setViewSlot(null);
      setChartSource({ mode: 'run' });
      setRuns([]);
      setCurves([]);
      setTState(preset.T);
      commitNetwork(net);
      void persistMeta({ currentNetworkId: net.id, currentRunId: null, T: preset.T });
      notify(`已载入教学网络：${preset.title}（建议 T=${preset.T}）`);
    },
    [commitNetwork, notify, persistMeta, stopTimer],
  );

  // ---- 图编辑动作 ----
  const addNode = useCallback(
    (kind: 'bs' | 'phase' | 'detector') => {
      if (!network) return;
      const count = network.nodes.length;
      const base =
        kind === 'bs'
          ? { label: `分束器 ${network.nodes.filter((n) => n.kind === 'bs').length + 1}` }
          : kind === 'phase'
            ? { label: `相移器 ${network.nodes.filter((n) => n.kind === 'phase').length + 1}`, phiDeg: 0 }
            : { label: `探测端 ${network.nodes.filter((n) => n.kind === 'detector').length + 1}` };
      const node = {
        id: pulseId(kind === 'bs' ? 'bs' : kind === 'phase' ? 'ps' : 'dt'),
        kind,
        x: 300 + (count % 4) * 70,
        y: 180 + (count % 5) * 60,
        ...base,
      } as PulseNetwork['nodes'][number];
      mutateNetwork((d) => {
        d.nodes.push(node);
      }, true);
      setSelection({ kind: 'node', id: node.id });
    },
    [network, mutateNetwork],
  );

  const moveNode = useCallback(
    (id: string, x: number, y: number) => {
      if (!network) return;
      const draft = structuredClone(network);
      const n = draft.nodes.find((nd) => nd.id === id);
      if (!n) return;
      n.x = Math.round(x * 10) / 10;
      n.y = Math.round(y * 10) / 10;
      // 坐标仅用于画布布局，引擎不读取；拖拽不使当前运行失效
      commitNetwork(draft);
    },
    [network, commitNetwork],
  );

  const updateNode = useCallback(
    (id: string, patch: Partial<PulseNetwork['nodes'][number]>) => {
      if (!network) return;
      // 相位编辑同时是“运行中换相位”：对当前未完成运行追加相位事件
      if (patch.phiDeg !== undefined && runRef.current && !runRef.current.isDone && !staleRef.current) {
        runRef.current.applyPhaseChange(id, patch.phiDeg);
        void persistRun();
        bump();
      }
      mutateNetwork((d) => {
        const n = d.nodes.find((nd) => nd.id === id);
        if (n) Object.assign(n, patch);
      });
    },
    [network, mutateNetwork, persistRun, bump],
  );

  const removeNode = useCallback(
    (id: string) => {
      mutateNetwork((d) => {
        d.nodes = d.nodes.filter((n) => n.id !== id);
        d.wires = d.wires.filter((w) => w.from.nodeId !== id && w.to.nodeId !== id);
        d.injections = d.injections.filter((i) => i.nodeId !== id);
      }, true);
      setSelection(null);
    },
    [mutateNetwork],
  );

  const addWire = useCallback(
    (from: PortRef, to: PortRef): string | null => {
      if (!network) return '没有打开的网络';
      if (from.nodeId === to.nodeId && from.port === to.port) return '不能把端口连到自身';
      const fromKey = `${from.nodeId}::${from.port}`;
      const toKey = `${to.nodeId}::${to.port}`;
      if (network.wires.some((w) => `${w.from.nodeId}::${w.from.port}` === fromKey)) {
        return '该输出端已有连线（出端最多一条；分支请用分束器），请先删除原连线';
      }
      if (network.wires.some((w) => `${w.to.nodeId}::${w.to.port}` === toKey)) {
        return '该输入端已有连线（入端最多一条），请先删除原连线';
      }
      const wire: PulseWire = { id: pulseId('w'), from, to, delay: 1 };
      mutateNetwork((d) => {
        d.wires.push(wire);
      }, true);
      setSelection({ kind: 'wire', id: wire.id });
      return null;
    },
    [network, mutateNetwork],
  );

  const updateWire = useCallback(
    (id: string, patch: Partial<PulseWire>) => {
      mutateNetwork((d) => {
        const w = d.wires.find((x) => x.id === id);
        if (w) Object.assign(w, patch);
      }, true);
    },
    [mutateNetwork],
  );

  const removeWire = useCallback(
    (id: string) => {
      mutateNetwork((d) => {
        d.wires = d.wires.filter((w) => w.id !== id);
      }, true);
      setSelection(null);
    },
    [mutateNetwork],
  );

  const addInjection = useCallback(() => {
    if (!network) return;
    const wired = new Set(network.wires.map((w) => `${w.to.nodeId}::${w.to.port}`));
    const target = network.nodes
      .flatMap((n) =>
        n.kind === 'detector' || n.kind === 'phase'
          ? [{ nodeId: n.id, port: 'in' }]
          : n.kind === 'bs'
            ? [{ nodeId: n.id, port: 'a' }, { nodeId: n.id, port: 'b' }]
            : [],
      )
      .find((p) => !wired.has(`${p.nodeId}::${p.port}`));
    if (!target) {
      notify('所有输入端都已接上游连线（含回环），不能再注入；请先删除连线或添加器件');
      return;
    }
    const inj: PulseInjection = {
      id: pulseId('inj'),
      nodeId: target.nodeId,
      port: target.port,
      t: viewSlot !== null ? Math.max(0, viewSlot) : 0,
      re: 1,
      im: 0,
    };
    mutateNetwork((d) => {
      d.injections.push(inj);
    }, true);
    setSelection({ kind: 'node', id: inj.nodeId });
  }, [network, viewSlot, mutateNetwork, notify]);

  const updateInjection = useCallback(
    (id: string, patch: Partial<PulseInjection>) => {
      mutateNetwork((d) => {
        const inj = d.injections.find((x) => x.id === id);
        if (inj) Object.assign(inj, patch);
      }, true);
    },
    [mutateNetwork],
  );

  const removeInjection = useCallback(
    (id: string) => {
      mutateNetwork((d) => {
        d.injections = d.injections.filter((i) => i.id !== id);
      }, true);
    },
    [mutateNetwork],
  );

  // ---- 运行控制 ----
  const createRun = useCallback((): PulseRun | null => {
    if (!network || !validation?.ok) return null;
    stopTimer();
    const run = new PulseRun(network, { T: Math.max(0, Math.floor(T)), phaseEvents: [] });
    runRef.current = run;
    staleRef.current = false;
    setStale(false);
    setViewSlot(null);
    setChartSource({ mode: 'run' });
    void persistRun();
    void persistMeta({ currentRunId: run.runId, T });
    bump();
    return run;
  }, [network, validation, T, stopTimer, persistRun, persistMeta, bump]);

  const stepOnce = useCallback(() => {
    let run = runRef.current;
    if (!run || staleRef.current) run = createRun();
    if (!run || run.isDone) return;
    const f = run.step();
    if (!f) return;
    run.status = 'paused';
    setViewSlot(run.frames.length - 1);
    bump();
    void persistRun('paused');
    void refreshRuns(network!.id);
  }, [createRun, persistRun, refreshRuns, network]);

  const play = useCallback(() => {
    let run = runRef.current;
    if (!run || staleRef.current) run = createRun();
    if (!run) return;
    if (run.isDone) run = createRun();
    if (!run) return;
    setPlaying(true);
    run.status = 'running';
    const tickOnce = () => {
      const r = runRef.current;
      if (!r) return;
      const batch = Math.max(1, Math.ceil((r.config.T + 1) / 48));
      for (let i = 0; i < batch; i++) {
        if (r.step() === null) break;
      }
      setViewSlot(r.frames.length - 1);
      bump();
      void persistRun('running');
      if (r.isDone) {
        r.status = 'done';
        setPlaying(false);
        stopTimer();
        void persistRun('done').then(() => network && refreshRuns(network.id));
        return;
      }
      timerRef.current = setTimeout(tickOnce, 90);
    };
    timerRef.current = setTimeout(tickOnce, 80);
  }, [createRun, persistRun, refreshRuns, stopTimer, network]);

  const pause = useCallback(() => {
    stopTimer();
    setPlaying(false);
    const run = runRef.current;
    if (run && !run.isDone) run.status = 'paused';
    void persistRun('paused');
    if (network) void refreshRuns(network.id);
    bump();
  }, [stopTimer, persistRun, refreshRuns, network, bump]);

  const resetRun = useCallback(() => {
    stopTimer();
    setPlaying(false);
    createRun();
    if (network) void refreshRuns(network.id);
  }, [createRun, stopTimer, refreshRuns, network]);

  const restoreRunRecord = useCallback(
    async (runId: string) => {
      const rec = await getPulseRun(runId);
      if (!rec) return;
      stopTimer();
      setPlaying(false);
      const run = PulseRun.restore(rec);
      runRef.current = run;
      staleRef.current = false;
      setStale(false);
      setViewSlot(run.frames.length - 1);
      setChartSource({ mode: 'run' });
      void persistMeta({ currentRunId: runId });
      bump();
      notify(`已恢复运行记录（${run.frames.length} 个时槽）`);
    },
    [bump, notify, persistMeta, stopTimer],
  );

  const deleteRunRecord = useCallback(
    async (runId: string) => {
      await deletePulseRun(runId);
      if (runRef.current?.runId === runId) {
        runRef.current = null;
        setViewSlot(null);
      }
      if (network) await refreshRuns(network.id);
    },
    [network, refreshRuns],
  );

  const setT = useCallback(
    (v: number) => {
      if (Number.isFinite(v)) {
        const ti = Math.max(0, Math.min(100000, Math.floor(v)));
        setTState(ti);
        void persistMeta({ T: ti });
      }
    },
    [persistMeta],
  );

  const selectSlot = useCallback((t: number | null) => setViewSlot(t), []);

  // ---- 确认曲线 ----
  const confirmCurve = useCallback(
    (name?: string) => {
      const run = runRef.current;
      if (!run || !network || run.frames.length === 0) {
        notify('请先推进至少一个时槽再保存确认曲线');
        return;
      }
      const rec = buildCurveRecord(network, run, name ?? `${network.name} · T=${run.config.T} · ${new Date().toLocaleString()}`);
      void putPulseCurve(rec).then(() => {
        setCurves((prev) => [rec, ...prev]);
        setChartSource({ mode: 'curve', id: rec.id });
        notify('确认曲线已单独保存（由复振幅传播帧生成）');
      });
    },
    [network, notify],
  );

  const viewCurve = useCallback((id: string) => setChartSource({ mode: 'curve', id }), []);
  const backToRunChart = useCallback(() => setChartSource({ mode: 'run' }), []);

  const deleteCurve = useCallback(
    async (id: string) => {
      await deletePulseCurve(id);
      setCurves((prev) => prev.filter((c) => c.id !== id));
      setChartSource((src) => (src.mode === 'curve' && src.id === id ? { mode: 'run' } : src));
    },
    [],
  );

  // ---- 导出 / 导入 ----
  const exportJson = useCallback(() => {
    if (!network) return;
    const run = runRef.current;
    const rec = run ? run.toRecord(run.status) : null;
    const bundle = buildPulseBundle(network, rec, curves, Date.now());
    downloadText(`${safeFileName(network.name)}-脉冲网络.json`, JSON.stringify(bundle, null, 2), 'application/json');
  }, [network, curves]);

  const importJson = useCallback(
    async (file: File) => {
      try {
        const text = await readTextFile(file);
        const bundle = parsePulseBundle(text);
        const net = structuredClone(bundle.network);
        net.id = pulseId('pn');
        net.name = `${bundle.network.name}（导入）`;
        net.createdAt = Date.now();
        net.updatedAt = Date.now();
        await putPulseNetwork(net);

        let restoredRun: PulseRun | null = null;
        if (bundle.run) {
          const rec = structuredClone(bundle.run);
          rec.runId = pulseId('pr');
          rec.networkId = net.id;
          rec.networkName = net.name;
          rec.baseNetwork.id = net.id;
          rec.baseNetwork.name = net.name;
          await putPulseRun(rec);
          restoredRun = PulseRun.restore(rec);
        }
        for (const c of bundle.curves ?? []) {
          const cc = structuredClone(c);
          cc.id = pulseId('pc');
          cc.networkId = net.id;
          cc.networkName = net.name;
          await putPulseCurve(cc);
        }
        stopTimer();
        setPlaying(false);
        runRef.current = restoredRun;
        staleRef.current = false;
        setStale(false);
        setSelection(null);
        setChartSource({ mode: 'run' });
        setNetwork(net);
        const all = await listPulseNetworks();
        setNetworks(all.sort((a, b) => b.updatedAt - a.updatedAt));
        await refreshRuns(net.id);
        await refreshCurves(net.id);
        setViewSlot(restoredRun ? restoredRun.frames.length - 1 : null);
        await persistMeta({ currentNetworkId: net.id, currentRunId: restoredRun?.runId ?? null });
        bump();
        notify(`导入成功：${net.name}；可直接查看时槽，或点“自动运行”按定义重放`);
      } catch (e) {
        notify(`导入失败：${(e as Error).message}`);
      }
    },
    [bump, notify, persistMeta, refreshCurves, refreshRuns, stopTimer],
  );

  const activeCurve: PulseCurveRecord | null =
    chartSource.mode === 'curve' ? curves.find((c) => c.id === chartSource.id) ?? null : null;

  return {
    ready,
    networks,
    network,
    validation,
    run: runRef.current,
    runs,
    curves,
    activeCurve,
    T,
    selection,
    viewSlot,
    chartSource,
    playing,
    stale,
    notice,
    actions: {
      notify,
      setSelection,
      setT,
      newNetwork,
      openNetwork,
      removeNetwork,
      loadPreset,
      addNode,
      moveNode,
      updateNode,
      removeNode,
      addWire,
      updateWire,
      removeWire,
      addInjection,
      updateInjection,
      removeInjection,
      stepOnce,
      play,
      pause,
      resetRun,
      restoreRunRecord,
      deleteRunRecord,
      selectSlot,
      confirmCurve,
      viewCurve,
      backToRunChart,
      deleteCurve,
      exportJson,
      importJson,
    },
  };
}

export type PulseLabApi = ReturnType<typeof usePulseLab>;
