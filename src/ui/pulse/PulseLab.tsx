/**
 * 离散相干脉冲网络模式的整体页面：顶栏（模式切换 / 导出导入）+ 三栏布局
 * （网络编辑、SVG 布网画布、运行与曲线）。
 */
import { useRef } from 'react';
import { usePulseLab } from '../../state/usePulseLab';
import { pulseSignature } from '../../pulse/network';
import PulseCanvas from './PulseCanvas';
import { PulseLeftPanel, PulseRightPanel } from './PulsePanels';

export default function PulseLab({ onSwitchRay }: { onSwitchRay: () => void }) {
  const lab = usePulseLab();
  const fileRef = useRef<HTMLInputElement | null>(null);

  if (!lab.ready || !lab.network) {
    return <div className="boot">正在打开相干脉冲网络工作台（IndexedDB）…</div>;
  }

  const net = lab.network;
  const sig = pulseSignature(net).slice(7, 15);

  return (
    <div className="pulse-app">
      <header className="topbar pulse-topbar">
        <div className="brand">🧮 离散相干脉冲网络 <span>Coherent Pulse Network · 复振幅时槽传播</span></div>
        <div className="toolbar">
          <button onClick={onSwitchRay} title="返回二维几何光线追迹实验台">← 几何分光台</button>
          <span className="pulse-net-title" title={net.id}>{net.name}</span>
          <button onClick={lab.actions.exportJson} disabled={!net}>导出可重放 JSON</button>
          <button onClick={() => fileRef.current?.click()} disabled={!net}>导入 JSON</button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void lab.actions.importJson(f);
              e.target.value = '';
            }}
          />
        </div>
      </header>

      <main className="pulse-layout">
        <aside className="pulse-sidebar pulse-sidebar-left">
          <PulseLeftPanel lab={lab} />
        </aside>

        <section className="pulse-canvas-panel">
          <div className="canvas-head">
            <h1>{net.name}</h1>
            <div className="meta-line">
              {net.nodes.length} 器件 · {net.wires.length} 延迟连线 · {net.injections.length} 注入 · 内容签名 {sig}
              {lab.run && <span className="pulse-run-tag">当前运行 {lab.run.runId.slice(-6)}</span>}
            </div>
          </div>
          <PulseCanvas lab={lab} />
          <p className="hint canvas-hint">
            每个整数时槽先聚齐全部到达，再让每个器件处理一次；连线延迟 ≥1，输出只进入未来槽。
            点输出端→点输入端连线；拖器件平移；点连线改延迟；右侧滑条/时间图选槽查看器件输入输出。
          </p>
        </section>

        <aside className="pulse-sidebar pulse-sidebar-right">
          <PulseRightPanel lab={lab} />
        </aside>
      </main>
    </div>
  );
}
