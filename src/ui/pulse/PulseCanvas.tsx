/**
 * 离散相干脉冲网络的 SVG 布网画布：
 * - 器件节点可拖拽平移；
 * - 点击输出端再点击输入端完成连线（入端/出端各至多一条，校验在 hub/引擎侧）；
 * - 连线中点可选中并在侧栏编辑正整数延迟；
 * - 选定查看时槽后，端口旁显示该槽聚齐/输出的复振幅模，探测端显示该槽强度。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { PulseLabApi } from '../../state/usePulseLab';
import type { PulseNode, PortRef } from '../../pulse/types';
import { NODE_LAYOUT, portAnchor, portKey } from '../../pulse/network';

export const CANVAS_W = 1040;
export const CANVAS_H = 620;

function fmtMag(z: { re: number; im: number } | undefined): string {
  if (!z) return '';
  const m = Math.hypot(z.re, z.im);
  if (m === 0) return '0';
  if (m < 1e-3 || m >= 1e4) return m.toExponential(1);
  return m.toFixed(3);
}

function wirePath(a: { x: number; y: number }, b: { x: number; y: number }): string {
  const dx = Math.max(46, Math.abs(b.x - a.x) * 0.5);
  return `M ${a.x} ${a.y} C ${a.x + dx} ${a.y}, ${b.x - dx} ${b.y}, ${b.x} ${b.y}`;
}

export default function PulseCanvas({ lab }: { lab: PulseLabApi }) {
  const { network, run, viewSlot, selection, actions } = lab;
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef<{ id: string; startX: number; startY: number; origX: number; origY: number } | null>(null);
  const [armed, setArmed] = useState<PortRef | null>(null);
  const [mouse, setMouse] = useState<{ x: number; y: number } | null>(null);

  const latestFrame = run && run.frames.length > 0 ? run.frames[run.frames.length - 1] : null;
  const frame = run && viewSlot !== null && viewSlot < run.frames.length ? run.frames[viewSlot] : latestFrame;
  const frameSlot = frame?.t ?? null;

  const toSvgCoords = useCallback((clientX: number, clientY: number) => {
    const svg = svgRef.current;
    if (!svg) return { x: 0, y: 0 };
    const ctm = svg.getScreenCTM?.();
    if (ctm) {
      const pt = svg.createSVGPoint();
      pt.x = clientX;
      pt.y = clientY;
      const p = pt.matrixTransform(ctm.inverse());
      return { x: p.x, y: p.y };
    }
    const r = svg.getBoundingClientRect();
    return {
      x: ((clientX - r.left) / Math.max(1, r.width)) * CANVAS_W,
      y: ((clientY - r.top) / Math.max(1, r.height)) * CANVAS_H,
    };
  }, []);

  // Esc 取消接线；Delete 删除选中（焦点在输入框时不触发）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      if (e.key === 'Escape') setArmed(null);
      if ((e.key === 'Delete' || e.key === 'Backspace') && !typing && selection) {
        if (selection.kind === 'node') actions.removeNode(selection.id);
        else actions.removeWire(selection.id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selection, actions]);

  if (!network) return null;

  const nodeById = new Map(network.nodes.map((n) => [n.id, n]));

  const onNodePointerDown = (e: React.PointerEvent<SVGGElement>, node: PulseNode) => {
    if (e.button !== 0) return;
    // 端口命中圆自己处理点击接线，不启动节点拖拽/指针捕获，否则会吞掉 port 的 click
    if ((e.target as Element).getAttribute?.('data-port-hit') === '1') return;
    e.stopPropagation();
    actions.setSelection({ kind: 'node', id: node.id });
    setArmed(null);
    const p = toSvgCoords(e.clientX, e.clientY);
    dragRef.current = { id: node.id, startX: p.x, startY: p.y, origX: node.x, origY: node.y };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* jsdom 等环境可能不支持 */
    }
  };

  const onNodePointerMove = (e: React.PointerEvent<SVGGElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const p = toSvgCoords(e.clientX, e.clientY);
    actions.moveNode(d.id, d.origX + (p.x - d.startX), d.origY + (p.y - d.startY));
  };

  const endDrag = (e: React.PointerEvent<SVGGElement>) => {
    dragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  };

  const onPortClick = (e: React.MouseEvent, node: PulseNode, portId: string, side: 'in' | 'out') => {
    e.stopPropagation();
    const ref: PortRef = { nodeId: node.id, port: portId };
    if (side === 'out') {
      setArmed((cur) => (cur && cur.nodeId === ref.nodeId && cur.port === ref.port ? null : ref));
      actions.setSelection({ kind: 'node', id: node.id });
      return;
    }
    // 输入端：若已 armed 输出端则完成连线
    if (armed) {
      const err = actions.addWire(armed, ref);
      if (err) actions.notify(err);
      setArmed(null);
    } else {
      actions.setSelection({ kind: 'node', id: node.id });
    }
  };

  const armedKey = armed ? portKey(armed.nodeId, armed.port) : null;
  const armedAnchor = armed ? portAnchor(nodeById.get(armed.nodeId)!, armed.port) : null;

  return (
    <div className="pulse-canvas-wrap">
      <svg
        ref={svgRef}
        className="pulse-canvas"
        viewBox={`0 0 ${CANVAS_W} ${CANVAS_H}`}
        role="img"
        aria-label="相干脉冲网络布网画布"
        onPointerMove={(e) => {
          if (armed) setMouse(toSvgCoords(e.clientX, e.clientY));
        }}
        onPointerDown={(e) => {
          // 仅点击空白背景时取消接线；端口/节点/连线各自 stopPropagation 或自行处理
          const t = e.target as Element;
          if (t.classList?.contains('pulse-bg') || t === svgRef.current) setArmed(null);
        }}
        onClick={() => actions.setSelection(null)}
      >
        <defs>
          <pattern id="pulse-grid" width="40" height="40" patternUnits="userSpaceOnUse">
            <path d="M 40 0 L 0 0 0 40" fill="none" stroke="#16233f" strokeWidth={1} />
          </pattern>
        </defs>
        <rect className="pulse-bg" x={0} y={0} width={CANVAS_W} height={CANVAS_H} fill="url(#pulse-grid)" />

        {/* 连线 */}
        {network.wires.map((w) => {
          const fromNode = nodeById.get(w.from.nodeId);
          const toNode = nodeById.get(w.to.nodeId);
          if (!fromNode || !toNode) return null;
          const a = portAnchor(fromNode, w.from.port);
          const b = portAnchor(toNode, w.to.port);
          const d = wirePath(a, b);
          const selected = selection?.kind === 'wire' && selection.id === w.id;
          const midX = (a.x + b.x) / 2;
          const midY = (a.y + b.y) / 2;
          const arrivalKey = portKey(w.to.nodeId, w.to.port);
          const arrival = frame?.portInputs[arrivalKey];
          const srcOut = frame?.devices[w.from.nodeId]?.outputs[w.from.port];
          return (
            <g key={w.id} className="pulse-wire-group">
              <path d={d} fill="none" stroke={selected ? '#38bdf8' : '#5b7196'} strokeWidth={selected ? 3.2 : 2.2} />
              <path
                d={d}
                fill="none"
                stroke="transparent"
                strokeWidth={18}
                style={{ cursor: 'pointer' }}
                onClick={(e) => {
                  e.stopPropagation();
                  actions.setSelection({ kind: 'wire', id: w.id });
                }}
              />
              {srcOut && cpxMag(srcOut) > 1e-12 && (
                <path d={d} fill="none" stroke="#7dd3fc" strokeWidth={1.2} strokeDasharray="2 6" opacity={0.8} />
              )}
              <g
                transform={`translate(${midX}, ${midY})`}
                style={{ cursor: 'pointer' }}
                onClick={(e) => {
                  e.stopPropagation();
                  actions.setSelection({ kind: 'wire', id: w.id });
                }}
              >
                <rect x={-26} y={-11} width={52} height={22} rx={11} fill="#0f1a2e" stroke={selected ? '#38bdf8' : '#33456b'} />
                <text textAnchor="middle" y={4} fontSize={11} fill={selected ? '#7dd3fc' : '#94a3b8'} style={{ fontVariantNumeric: 'tabular-nums' }}>
                  τ={w.delay}
                </text>
                {arrival && cpxMag(arrival) > 1e-12 && (
                  <text textAnchor="middle" y={-15} fontSize={10} fill="#6ee7b7" style={{ paintOrder: 'stroke', stroke: '#0a1326', strokeWidth: 3 }}>
                    达 {fmtMag(arrival)}
                  </text>
                )}
              </g>
            </g>
          );
        })}

        {/* 接线临时橡皮筋 */}
        {armed && armedAnchor && (
          <line
            x1={armedAnchor.x}
            y1={armedAnchor.y}
            x2={mouse?.x ?? armedAnchor.x + 120}
            y2={mouse?.y ?? armedAnchor.y}
            stroke="#fbbf24"
            strokeWidth={2}
            strokeDasharray="6 5"
            opacity={0.8}
          />
        )}

        {/* 器件节点 */}
        {network.nodes.map((node) => {
          const layout = NODE_LAYOUT[node.kind];
          const selected = selection?.kind === 'node' && selection.id === node.id;
          const df = frame?.devices[node.id];
          const liveIntensity =
            node.kind === 'detector'
              ? frame?.detector[node.id] ?? (run ? run.detectorSeries(node.id).at(-1) ?? 0 : 0)
              : null;
          return (
            <g
              key={node.id}
              className="pulse-node"
              transform={`translate(${node.x}, ${node.y})`}
              onPointerDown={(e) => onNodePointerDown(e, node)}
              onPointerMove={onNodePointerMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              onClick={(e) => e.stopPropagation()}
              style={{ cursor: 'grab' }}
            >
              {selected && <rect x={-layout.w / 2 - 5} y={-layout.h / 2 - 5} width={layout.w + 10} height={layout.h + 10} rx={14} fill="none" stroke="#38bdf8" strokeWidth={1.6} strokeDasharray="5 4" />}
              {node.kind === 'bs' && (
                <>
                  <rect x={-layout.w / 2} y={-layout.h / 2} width={layout.w} height={layout.h} rx={10} fill="#16233f" stroke={selected ? '#38bdf8' : '#3b5075'} strokeWidth={1.6} />
                  <line x1={-20} y1={16} x2={20} y2={-16} stroke="#818cf8" strokeWidth={3} strokeLinecap="round" />
                  <line x1={-20} y1={-16} x2={20} y2={16} stroke="#33456b" strokeWidth={1.2} strokeDasharray="3 3" />
                  <text textAnchor="middle" y={-layout.h / 2 + 15} fontSize={12.5} fill="#e2e8f0" fontWeight={600}>{node.label}</text>
                  <text textAnchor="middle" y={layout.h / 2 - 8} fontSize={9.5} fill="#7c8db0">BS · (a+ib)/√2</text>
                </>
              )}
              {node.kind === 'phase' && (
                <>
                  <rect x={-layout.w / 2} y={-layout.h / 2} width={layout.w} height={layout.h} rx={10} fill="#1d1b3a" stroke={selected ? '#38bdf8' : '#6d63c9'} strokeWidth={1.6} />
                  <text textAnchor="middle" y={-8} fontSize={12.5} fill="#e2e8f0" fontWeight={600}>{node.label}</text>
                  <text textAnchor="middle" y={14} fontSize={14} fill="#c4b5fd" fontWeight={700} style={{ fontVariantNumeric: 'tabular-nums' }}>
                    φ = {Math.round((node.phiDeg ?? 0) * 100) / 100}°
                  </text>
                </>
              )}
              {node.kind === 'detector' && (
                <>
                  <rect x={-layout.w / 2} y={-layout.h / 2} width={layout.w} height={layout.h} rx={10} fill="#10231c" stroke={selected ? '#38bdf8' : '#2f8f6b'} strokeWidth={1.6} />
                  <circle cx={0} cy={-6} r={9} fill="none" stroke="#34d399" strokeWidth={2} />
                  <circle cx={0} cy={-6} r={3.4} fill={liveIntensity !== null && liveIntensity > 1e-12 ? '#34d399' : '#1c3a2e'} />
                  <text textAnchor="middle" y={16} fontSize={12.5} fill="#e2e8f0" fontWeight={600}>{node.label}</text>
                  <text textAnchor="middle" y={-layout.h / 2 + 12} fontSize={10} fill="#6ee7b7" style={{ fontVariantNumeric: 'tabular-nums' }}>
                    I={fmtMag({ re: liveIntensity ?? 0, im: 0 })}
                  </text>
                </>
              )}

              {/* 端口 */}
              {[...layout.inputs.map((p) => ({ ...p, side: 'in' as const })), ...layout.outputs.map((p) => ({ ...p, side: 'out' as const }))].map((p) => {
                const isArmed = armedKey === portKey(node.id, p.id);
                const isTarget = armed !== null && p.side === 'in' && !isArmed;
                const val = p.side === 'in' ? frame?.portInputs[portKey(node.id, p.id)] : df?.outputs[p.id];
                const mag = val ? cpxMag(val) : 0;
                return (
                  <g key={p.id}>
                    {mag > 1e-12 && (
                      <circle cx={p.dx} cy={p.dy} r={11 + Math.min(10, Math.sqrt(mag) * 6)} fill={p.side === 'in' ? '#34d399' : '#fbbf24'} opacity={0.18} />
                    )}
                    <circle
                      data-port-hit="1"
                      data-port-key={portKey(node.id, p.id)}
                      cx={p.dx}
                      cy={p.dy}
                      r={12}
                      fill="transparent"
                      style={{ cursor: 'pointer' }}
                      onClick={(e) => onPortClick(e, node, p.id, p.side)}
                    />
                    <circle
                      className={`pulse-port ${isTarget ? 'port-target' : ''} ${isArmed ? 'port-armed' : ''}`}
                      cx={p.dx}
                      cy={p.dy}
                      r={6.5}
                      fill="#0b1220"
                      stroke={p.side === 'in' ? '#34d399' : '#fbbf24'}
                      strokeWidth={2}
                      style={{ pointerEvents: 'none' }}
                    />
                    <text
                      x={p.dx + (p.side === 'out' ? 12 : -12)}
                      y={p.dy + 3.5}
                      textAnchor={p.side === 'out' ? 'start' : 'end'}
                      fontSize={10}
                      fill="#94a3b8"
                      style={{ pointerEvents: 'none' }}
                    >
                      {p.id}
                    </text>
                    {mag > 1e-12 && (
                      <text
                        x={p.dx + (p.side === 'out' ? 12 : -12)}
                        y={p.dy - 8}
                        textAnchor={p.side === 'out' ? 'start' : 'end'}
                        fontSize={10}
                        fill={p.side === 'in' ? '#6ee7b7' : '#fcd34d'}
                        style={{ pointerEvents: 'none', paintOrder: 'stroke', stroke: '#0a1326', strokeWidth: 3, fontVariantNumeric: 'tabular-nums' }}
                      >
                        {fmtMag(val)}
                      </text>
                    )}
                  </g>
                );
              })}
            </g>
          );
        })}

        {/* 接线提示 */}
        {armed && (
          <g>
            <rect x={CANVAS_W / 2 - 250} y={10} width={500} height={26} rx={13} fill="#422006" stroke="#b45309" />
            <text x={CANVAS_W / 2} y={27} textAnchor="middle" fontSize={12.5} fill="#fde68a">
              已选择输出端 {armed.nodeId}.{armed.port} —— 点击绿色输入端完成连线；Esc 取消
            </text>
          </g>
        )}
        {frameSlot !== null && !armed && (
          <g>
            <rect x={12} y={CANVAS_H - 34} width={210} height={24} rx={12} fill="#0f1a2e" stroke="#24344f" />
            <text x={117} y={CANVAS_H - 18} textAnchor="middle" fontSize={11.5} fill="#94a3b8">
              画布振幅叠层：查看时槽 t = {frameSlot}
            </text>
          </g>
        )}
      </svg>
    </div>
  );
}

function cpxMag(z: { re: number; im: number }): number {
  return Math.hypot(z.re, z.im);
}
