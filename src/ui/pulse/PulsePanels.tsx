/**
 * 相干脉冲网络的左右侧栏：网络/预设/器件/属性/注入编辑，
 * 运行控制、能量账、工作台账、探测曲线图、选槽器件 IO 检视、运行与曲线记录。
 */
import type { PulseLabApi } from '../../state/usePulseLab';
import type { PulseNode, PulseWire } from '../../pulse/types';
import { PULSE_PRESETS, injectableInputPorts, NODE_LAYOUT, portKey } from '../../pulse/network';
import { fmtPower, fmtTime } from '../format';
import PulseChart, { detectorColor, type ChartSeries } from './PulseChart';

// ---- 通用小控件 ----
function NumField({ label, value, step = 1, min, onChange, digits }: {
  label: string;
  value: number;
  step?: number;
  min?: number;
  onChange: (v: number) => void;
  digits?: number;
}) {
  return (
    <label className="num-field">
      <span>{label}</span>
      <input
        type="number"
        value={Number.isFinite(value) ? (digits !== undefined ? Number(value.toFixed(digits)) : value) : ''}
        step={step}
        min={min}
        onChange={(e) => {
          const v = Number(e.target.value);
          if (Number.isFinite(v)) onChange(v);
        }}
      />
    </label>
  );
}

function Section({ title, extra, children, className = '' }: {
  title: string;
  extra?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={`panel pulse-panel ${className}`}>
      <h2>{title}{extra}</h2>
      {children}
    </section>
  );
}

function fmtCpx(z: { re: number; im: number } | undefined): string {
  if (!z) return '—';
  const sign = z.im >= 0 ? '+' : '−';
  return `${z.re.toFixed(3)} ${sign} ${Math.abs(z.im).toFixed(3)}i`;
}

function nodePortLabel(node: PulseNode | undefined, port: string): string {
  if (!node) return `${port}`;
  const def = [...NODE_LAYOUT[node.kind].inputs, ...NODE_LAYOUT[node.kind].outputs].find((p) => p.id === port);
  return `${node.label}·${def?.name ?? port}`;
}

// ============================ 左侧栏 ============================

export function PulseLeftPanel({ lab }: { lab: PulseLabApi }) {
  const { network, networks, validation, actions } = lab;
  if (!network) return null;
  const injectable = injectableInputPorts(network);

  return (
    <>
      <Section title="脉冲网络">
        <label className="num-field">
          <span>已保存网络（定义独立保存）</span>
          <select value={network.id} onChange={(e) => void actions.openNetwork(e.target.value)}>
            {networks.map((n) => (
              <option key={n.id} value={n.id}>{n.name}</option>
            ))}
          </select>
        </label>
        <div className="btn-row">
          <button onClick={actions.newNetwork}>＋ 空白新建</button>
          <button
            className="danger"
            onClick={() => {
              if (window.confirm(`删除网络「${network.name}」及其运行记录与确认曲线？`)) void actions.removeNetwork(network.id);
            }}
          >
            删除当前
          </button>
        </div>
        <label className="num-field">
          <span>载入教学网络（新建副本）</span>
          <select value="" onChange={(e) => { if (e.target.value) actions.loadPreset(e.target.value); }}>
            <option value="">— 选择教学场景 —</option>
            {PULSE_PRESETS.map((p) => (
              <option key={p.key} value={p.key} title={p.description}>{p.title}</option>
            ))}
          </select>
        </label>
        {validation && !validation.ok && (
          <div className="err-box pulse-errors">
            {validation.errors.map((e, i) => <div key={i}>✕ {e}</div>)}
          </div>
        )}
        {validation && validation.warnings.length > 0 && (
          <div className="warn-box">
            {validation.warnings.map((w, i) => <div key={i}>⚠ {w}</div>)}
          </div>
        )}
      </Section>

      <Section title="器件库">
        <div className="btn-row">
          <button className="primary" onClick={() => actions.addNode('bs')}>＋ 分束器</button>
          <button onClick={() => actions.addNode('phase')}>＋ 相移器</button>
          <button onClick={() => actions.addNode('detector')}>＋ 探测端</button>
        </div>
        <p className="hint">
          布网：点器件右侧<span className="port-dot out" />输出端，再点目标左侧<span className="port-dot in" />输入端。
          入端/出端各最多一条连线，分支必须用分束器；每条连线都是正整数延迟线。
        </p>
      </Section>

      <SelectionEditor lab={lab} />

      <Section title={`脉冲注入（${network.injections.length}）`}>
        <button className="primary" onClick={actions.addInjection}>＋ 添加注入脉冲</button>
        {network.injections.length === 0 && <p className="hint">尚无注入：运行结果将全为 0（空输入）。</p>}
        <ul className="inj-list">
          {network.injections.map((inj) => {
            return (
              <li key={inj.id} className="inj-item">
                <div className="inj-head">
                  <select
                    className="inj-target"
                    value={`${inj.nodeId}::${inj.port}`}
                    onChange={(e) => {
                      const [nodeId, port] = e.target.value.split('::');
                      actions.updateInjection(inj.id, { nodeId, port });
                    }}
                    title="注入目标输入端口"
                  >
                    {network.nodes.flatMap((n) =>
                      NODE_LAYOUT[n.kind].inputs.map((p) => (
                        <option key={portKey(n.id, p.id)} value={portKey(n.id, p.id)}>
                          {nodePortLabel(n, p.id)}
                        </option>
                      )),
                    )}
                  </select>
                  <button className="mini danger" onClick={() => actions.removeInjection(inj.id)}>删</button>
                </div>
                <div className="inj-fields">
                  <NumField label="时槽 t" value={inj.t} min={0} onChange={(v) => actions.updateInjection(inj.id, { t: Math.max(0, Math.floor(v)) })} />
                  <NumField label="实部 Re" step={0.1} digits={4} value={inj.re} onChange={(v) => actions.updateInjection(inj.id, { re: v })} />
                  <NumField label="虚部 Im" step={0.1} digits={4} value={inj.im} onChange={(v) => actions.updateInjection(inj.id, { im: v })} />
                </div>
                <div className="inj-preview">合并前该条 |A|² = {fmtPower(inj.re * inj.re + inj.im * inj.im, 4)}</div>
              </li>
            );
          })}
        </ul>
        <p className="hint">
          同端同槽多条注入先复振幅相加；注入只允许落在无上游连线的入端。
          当前可注入：{injectable.length ? injectable.map((p) => `${nodePortLabel(network.nodes.find((n) => n.id === p.nodeId), p.port)}`).join('、') : '无（所有入端均已接线）'}
        </p>
      </Section>
    </>
  );
}

function SelectionEditor({ lab }: { lab: PulseLabApi }) {
  const { network, selection, actions } = lab;
  if (!network || !selection) {
    return (
      <Section title="属性编辑">
        <p className="hint">点击画布中的器件或连线进行编辑；选中后按 Delete 可删除。</p>
      </Section>
    );
  }
  if (selection.kind === 'node') {
    const node = network.nodes.find((n) => n.id === selection.id);
    if (!node) return null;
    return (
      <Section title="器件属性">
        <label className="num-field">
          <span>名称</span>
          <input value={node.label} onChange={(e) => actions.updateNode(node.id, { label: e.target.value })} />
        </label>
        {node.kind === 'phase' && (
          <>
            <NumField
              label="相移 φ（度）：输出乘 exp(iφ)"
              value={node.phiDeg ?? 0}
              step={1}
              digits={2}
              onChange={(v) => actions.updateNode(node.id, { phiDeg: v })}
            />
            <div className="btn-row">
              {[0, 90, 180, -90].map((deg) => (
                <button key={deg} className="mini" onClick={() => actions.updateNode(node.id, { phiDeg: deg })}>
                  φ={deg}°{deg === 180 ? '（×−1）' : ''}
                </button>
              ))}
            </div>
            <p className="hint">运行中修改相位会作为相位事件作用于下一槽及以后，已记录时槽不变。</p>
          </>
        )}
        {node.kind === 'bs' && (
          <div className="bs-formula">
            同槽输入 a、b：<br />
            出1 = (a + i b)/√2<br />
            出2 = (i a + b)/√2
          </div>
        )}
        {node.kind === 'detector' && (
          <p className="hint">探测端无输出；每槽读数为该端聚齐总振幅的模平方 |A(t)|²。</p>
        )}
        <div className="btn-row">
          <button className="danger" onClick={() => actions.removeNode(node.id)}>删除该器件（连带连线/注入）</button>
        </div>
      </Section>
    );
  }
  const wire: PulseWire | undefined = network.wires.find((w) => w.id === selection.id);
  if (!wire) return null;
  const fromNode = network.nodes.find((n) => n.id === wire.from.nodeId);
  const toNode = network.nodes.find((n) => n.id === wire.to.nodeId);
  return (
    <Section title="连线属性（延迟线）">
      <div className="wire-endpoint">
        <span className="chip chip-out">{nodePortLabel(fromNode, wire.from.port)}（出）</span>
        <span className="wire-arrow">→</span>
        <span className="chip chip-in">{nodePortLabel(toNode, wire.to.port)}（入）</span>
      </div>
      <NumField
        label="延迟 d（正整数时槽）：写出后第 d 槽到达"
        value={wire.delay}
        min={1}
        onChange={(v) => actions.updateWire(wire.id, { delay: Math.max(1, Math.floor(v)) })}
      />
      <p className="hint">延迟 ≥1 保证器件输出只进入未来槽；回环因此不会产生零时无限循环。</p>
      <div className="btn-row">
        <button className="danger" onClick={() => actions.removeWire(wire.id)}>删除连线</button>
      </div>
    </Section>
  );
}

// ============================ 右侧栏 ============================

const STATUS_LABEL: Record<string, string> = {
  ready: '未开始',
  paused: '已暂停',
  running: '自动运行中',
  done: '已到达 T',
};

export function PulseRightPanel({ lab }: { lab: PulseLabApi }) {
  const { network, run, runs, curves, activeCurve, T, playing, stale, viewSlot, chartSource, validation, actions } = lab;
  if (!network) return null;
  const ledger = run?.ledger() ?? null;
  const detectors = network.nodes.filter((n) => n.kind === 'detector');

  const chartSeries: ChartSeries[] = activeCurve
    ? activeCurve.detectors.map((d, i) => ({ nodeId: d.nodeId, label: d.label, values: d.values, color: detectorColor(i) }))
    : detectors.map((n, i) => ({ nodeId: n.id, label: n.label, values: run ? run.detectorSeries(n.id) : [], color: detectorColor(i) }));
  const chartT = activeCurve ? activeCurve.T : run?.config.T ?? T;

  const latestFrame = run && run.frames.length > 0 ? run.frames[run.frames.length - 1] : null;
  const frame = run && viewSlot !== null && viewSlot < run.frames.length ? run.frames[viewSlot] : latestFrame;
  const scrubMax = Math.max(0, (run?.frames.length ?? 1) - 1);
  const scrubValue = viewSlot ?? (run ? run.frames.length - 1 : 0);

  const runDisabled = !validation?.ok;
  const stepDisabled = runDisabled || run?.isDone === true;

  return (
    <>
      <Section title="运行控制" extra={<span className={`badge ${run?.isDone ? 'ok' : 'pending'}`}>{STATUS_LABEL[run?.status ?? 'ready']}</span>}>
        <NumField label="最大时槽 T（只处理 0..T，含端点；对下一次新运行生效）" value={T} min={0} onChange={actions.setT} />
        <div className="btn-row">
          <button className="primary" disabled={stepDisabled} onClick={actions.stepOnce}>单槽推进</button>
          {playing ? (
            <button onClick={actions.pause}>暂停</button>
          ) : (
            <button disabled={runDisabled} onClick={actions.play}>
              {run && run.frames.length > 0 && !run.isDone ? '继续自动运行' : '自动运行到 T'}
            </button>
          )}
          <button disabled={runDisabled} onClick={actions.resetRun}>重置（新运行）</button>
        </div>
        <table className="stats-table">
          <tbody>
            <tr><td>模拟时钟</td><td>下一槽 {run?.nextSlot ?? 0} / T={run?.config.T ?? T}</td></tr>
            <tr><td>已记录时槽</td><td>{run?.frames.length ?? 0}</td></tr>
            <tr><td>运行快照</td><td>{run ? `${run.runId.slice(-6)}（定义已改请重置）` : '无'}</td></tr>
          </tbody>
        </table>
        {runDisabled && <div className="err-box">网络校验未通过，请先修正左侧错误后再运行。</div>}
        {stale && (
          <div className="old-banner pulse-stale">
            网络定义已修改，当前显示的是旧运行的时槽（旧到达不会串入新网络）。
            <button className="mini primary" onClick={actions.resetRun}>用当前网络开始新运行</button>
          </div>
        )}
        {lab.notice && <div className="warn-box">{lab.notice}</div>}
      </Section>

      <Section title="能量账（复振幅传播）">
        {!ledger ? (
          <p className="hint">尚无运行数据。能量分区：已探测 + 已离开 + 在途 = 本次已注入合并基数。</p>
        ) : (
          <>
            <table className="ledger-table">
              <tbody>
                <tr><td>本次注入基数（0..T 合并）</td><td>{fmtPower(ledger.injectionBaseT)}</td></tr>
                <tr><td>　其中已进入当前前沿</td><td>{fmtPower(ledger.injectionEntered)}</td></tr>
                <tr><td>已探测 Σ|A|²</td><td><strong>{fmtPower(ledger.detected)}</strong></td></tr>
                <tr><td>已离开网络（悬空输出）</td><td>{fmtPower(ledger.left)}</td></tr>
                <tr><td>在途（延迟环内，截止后到达）</td><td>{fmtPower(ledger.inFlight)}</td></tr>
                <tr><td>截止外未来注入（t&gt;T，另列）</td><td>{fmtPower(ledger.injectionBeyondT)}</td></tr>
                <tr className={ledger.ok ? '' : 'bad-row'}>
                  <td>总能量差（须 ≤1e-8）</td>
                  <td>{ledger.conservationGap.toExponential(2)} {ledger.ok ? '✓' : '✗'}</td>
                </tr>
                <tr><td>逐槽最大差</td><td>{ledger.maxAbsGap.toExponential(2)}</td></tr>
              </tbody>
            </table>
            <table className="stats-table">
              <thead><tr><th>探测端</th><th>累计强度</th></tr></thead>
              <tbody>
                {detectors.map((n, i) => (
                  <tr key={n.id}>
                    <td><span className="chart-dot" style={{ background: detectorColor(i) }} />{n.label}</td>
                    <td>{fmtPower(ledger.perDetector[n.id] ?? 0)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="hint">截止时延迟环内的能量是“在途”（尾部将在 T 之后到达），不是吸收损失。</p>
          </>
        )}
      </Section>

      <Section title="工作台账（扫描策略）">
        {!run ? (
          <p className="hint">选择逐槽扫描 + 每线延迟环缓冲；运行后记录空槽访问、器件处理、排队与合并。</p>
        ) : (
          <table className="stats-table">
            <tbody>
              <tr><td>已访问时槽</td><td>{run.stats.slotsVisited}</td></tr>
              <tr><td>空槽访问（无活动）</td><td>{run.stats.emptySlotVisits}</td></tr>
              <tr><td>器件处理次数</td><td>{run.stats.deviceProcessCalls}（有活动 {run.stats.activeDeviceProcesses}）</td></tr>
              <tr><td>延迟环排队写入 / 交付</td><td>{run.stats.queuePushes} / {run.stats.queueDeliveries}</td></tr>
              <tr><td>端口合并次数</td><td>{run.stats.mergeOps}</td></tr>
              <tr><td>环缓冲容量 Σd / 峰值非零槽</td><td>{run.stats.wireBufferCapacity} / {run.stats.peakQueuedNonZero}</td></tr>
            </tbody>
          </table>
        )}
      </Section>

      <Section
        title="探测端时间图"
        extra={
          chartSource.mode === 'curve'
            ? <button className="mini" onClick={actions.backToRunChart}>返回运行曲线</button>
            : <button className="mini primary" disabled={!run || run.frames.length === 0} onClick={() => actions.confirmCurve()}>保存确认曲线</button>
        }
      >
        {activeCurve && <div className="meta-line">正在查看确认曲线：{activeCurve.name}（T={activeCurve.T}，{fmtTime(activeCurve.createdAt)}）</div>}
        <PulseChart series={chartSeries} T={chartT} selectedSlot={viewSlot} onSelectSlot={actions.selectSlot} />
        {curves.length > 0 && (
          <ul className="curve-list">
            {curves.map((c) => (
              <li key={c.id} className={chartSource.mode === 'curve' && chartSource.id === c.id ? 'viewing' : ''}>
                <button className="exp-btn" onClick={() => actions.viewCurve(c.id)}>
                  <span>{c.name}</span>
                  <span className="sig">{c.detectors.length} 探测端 · T={c.T} · {fmtTime(c.createdAt)}</span>
                </button>
                <button className="mini danger" onClick={() => void actions.deleteCurve(c.id)}>删</button>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="选槽器件输入 / 输出">
        {!run || run.frames.length === 0 ? (
          <p className="hint">运行后可用滑条或点击时间图选择时槽，查看每个器件该槽聚齐的输入与处理后的复振幅输出。</p>
        ) : (
          <>
            <div className="slot-scrub">
              <button className="mini" disabled={scrubValue <= 0} onClick={() => actions.selectSlot(Math.max(0, scrubValue - 1))}>‹ 上槽</button>
              <input
                type="range"
                min={0}
                max={scrubMax}
                value={scrubValue}
                onChange={(e) => actions.selectSlot(Number(e.target.value))}
                aria-label="选择查看时槽"
              />
              <button className="mini" disabled={scrubValue >= scrubMax} onClick={() => actions.selectSlot(Math.min(scrubMax, scrubValue + 1))}>下槽 ›</button>
              <button className="mini" onClick={() => actions.selectSlot(scrubMax)}>最新</button>
            </div>
            <div className="slot-current">查看时槽 t = <strong>{frame?.t ?? scrubValue}</strong>（共 {run.frames.length} 帧）</div>
            {frame && (
              <div className="io-inspector">
                {Object.values(frame.devices).map((df) => {
                  const node = run.baseNetwork.nodes.find((n) => n.id === df.nodeId);
                  return (
                    <div key={df.nodeId} className="io-card">
                      <div className="io-head">
                        <span className={`chip chip-${df.kind}`}>{df.kind === 'bs' ? '分束器' : df.kind === 'phase' ? '相移器' : '探测端'}</span>
                        <b>{node?.label ?? df.nodeId}</b>
                        {df.kind === 'phase' && <span className="io-phi">φ={df.phiDeg}°</span>}
                        {df.kind === 'detector' && <span className="io-int">I={fmtPower(df.intensity ?? 0, 6)}</span>}
                      </div>
                      <div className="io-rows">
                        {Object.entries(df.inputs).map(([p, z]) => (
                          <div key={`in-${p}`} className="io-row">
                            <span className="io-port in">{p} 入</span>
                            <span className="io-cpx">{fmtCpx(z)}</span>
                            <span className="io-mag">|A|={Math.hypot(z.re, z.im).toFixed(4)}</span>
                          </div>
                        ))}
                        {Object.entries(df.outputs).map(([p, z]) => (
                          <div key={`out-${p}`} className="io-row">
                            <span className="io-port out">{p} 出</span>
                            <span className="io-cpx">{fmtCpx(z)}</span>
                            <span className="io-mag">|A|={Math.hypot(z.re, z.im).toFixed(4)}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </Section>

      <Section title={`运行记录（${runs.length}）`}>
        {runs.length === 0 && <p className="hint">每次运行的时槽帧独立保存于此；改线不会覆盖旧运行。</p>}
        <ul className="exp-list">
          {runs.map((r) => (
            <li key={r.runId} className={run?.runId === r.runId ? 'viewing' : ''}>
              <button className="exp-btn" onClick={() => void actions.restoreRunRecord(r.runId)}>
                <span>{r.networkName} · {r.runId.slice(-6)}</span>
                <span className="sig">{r.status} · {r.frames.length} 槽 · {fmtTime(r.updatedAt)}</span>
              </button>
              <button className="mini danger" onClick={() => void actions.deleteRunRecord(r.runId)}>删</button>
            </li>
          ))}
        </ul>
      </Section>
    </>
  );
}
