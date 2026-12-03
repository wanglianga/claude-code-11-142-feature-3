/**
 * 探测端强度时间图：所有曲线都来自引擎逐槽复振幅传播帧
 * （detector[nodeId] = |A_in(t)|²），不做任何路径强度相加或人工造数。
 */
import { useMemo } from 'react';

export interface ChartSeries {
  nodeId: string;
  label: string;
  values: number[];
  color: string;
}

export const DETECTOR_COLORS = ['#38bdf8', '#f472b6', '#34d399', '#fbbf24', '#a78bfa', '#fb923c'];

export function detectorColor(index: number): string {
  return DETECTOR_COLORS[index % DETECTOR_COLORS.length];
}

function niceMax(v: number): number {
  if (!(v > 0)) return 1;
  const pow = 10 ** Math.floor(Math.log10(v));
  const n = v / pow;
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
  return step * pow;
}

function fmtAxis(v: number): string {
  if (v === 0) return '0';
  if (Math.abs(v) >= 10000 || Math.abs(v) < 1e-3) return v.toExponential(1);
  return String(Number(v.toFixed(2)));
}

interface PulseChartProps {
  series: ChartSeries[];
  /** 横轴最大时槽（运行 T，含端点） */
  T: number;
  selectedSlot: number | null;
  onSelectSlot?: (t: number) => void;
  height?: number;
}

const W = 720;
const PAD_L = 46;
const PAD_R = 14;
const PAD_T = 14;
const PAD_B = 28;

export default function PulseChart({ series, T, selectedSlot, onSelectSlot, height = 240 }: PulseChartProps) {
  const H = height;
  const plotW = W - PAD_L - PAD_R;
  const plotH = H - PAD_T - PAD_B;
  const tMax = Math.max(0, Math.floor(T));

  const maxY = useMemo(() => {
    let m = 0;
    for (const s of series) for (const v of s.values) if (Number.isFinite(v) && v > m) m = v;
    return niceMax(m * 1.05);
  }, [series]);

  const xOf = (t: number) => PAD_L + (tMax === 0 ? 0 : (t / tMax) * plotW);
  const yOf = (v: number) => PAD_T + plotH * (1 - Math.min(1, Math.max(0, v / maxY)));

  const ticksY = [0, 0.25, 0.5, 0.75, 1].map((f) => f * maxY);
  const tickStep = Math.max(1, Math.ceil(tMax / 10));
  const ticksX: number[] = [];
  for (let t = 0; t <= tMax; t += tickStep) ticksX.push(t);
  if (ticksX[ticksX.length - 1] !== tMax) ticksX.push(tMax);

  const hasData = series.some((s) => s.values.length > 0 && s.values.some((v) => v > 0));

  const slotFromEvent = (e: React.MouseEvent<SVGRectElement>) => {
    if (!onSelectSlot) return;
    const svg = e.currentTarget.ownerSVGElement;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * W;
    const t = Math.round(((px - PAD_L) / plotW) * tMax);
    onSelectSlot(Math.max(0, Math.min(tMax, t)));
  };

  const cursorX = selectedSlot !== null && selectedSlot >= 0 && selectedSlot <= tMax ? xOf(selectedSlot) : null;

  return (
    <div className="pulse-chart-wrap">
      <svg
        className="pulse-chart"
        viewBox={`0 0 ${W} ${H}`}
        width="100%"
        role="img"
        aria-label="各探测端强度随时槽变化曲线"
      >
        {/* 网格与纵轴 */}
        {ticksY.map((v) => (
          <g key={`y-${v}`}>
            <line x1={PAD_L} x2={W - PAD_R} y1={yOf(v)} y2={yOf(v)} stroke="#24344f" strokeWidth={1} />
            <text x={PAD_L - 6} y={yOf(v) + 3.5} textAnchor="end" fontSize={10} fill="#94a3b8">
              {fmtAxis(v)}
            </text>
          </g>
        ))}
        {ticksX.map((t) => (
          <g key={`x-${t}`}>
            <line x1={xOf(t)} x2={xOf(t)} y1={PAD_T} y2={PAD_T + plotH} stroke="#1b2942" strokeWidth={1} />
            <text x={xOf(t)} y={H - 10} textAnchor="middle" fontSize={10} fill="#94a3b8">
              {t}
            </text>
          </g>
        ))}
        <text x={12} y={PAD_T + 6} fontSize={10} fill="#64748b">|A|²</text>
        <text x={PAD_L + plotW / 2} y={H - 2} textAnchor="middle" fontSize={10} fill="#64748b">时槽 t（点击曲线区选槽）</text>

        {/* 选中槽游标 */}
        {cursorX !== null && (
          <line x1={cursorX} x2={cursorX} y1={PAD_T} y2={PAD_T + plotH} stroke="#e2e8f0" strokeWidth={1} strokeDasharray="3 3" opacity={0.7} />
        )}

        {/* 探测端曲线（数据来自复振幅传播帧） */}
        {series.map((s) => {
          if (s.values.length === 0) return null;
          const pts = s.values.map((v, t) => `${xOf(t)},${yOf(v)}`).join(' ');
          return (
            <g key={s.nodeId}>
              <polyline
                className="pulse-chart-line"
                points={pts}
                fill="none"
                stroke={s.color}
                strokeWidth={2.2}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
              {s.values.length <= 40 &&
                s.values.map((v, t) =>
                  v > 0 ? (
                    <circle key={t} cx={xOf(t)} cy={yOf(v)} r={2.4} fill={s.color} />
                  ) : null,
                )}
            </g>
          );
        })}

        {!hasData && (
          <text x={W / 2} y={H / 2} textAnchor="middle" fontSize={13} fill="#64748b">
            暂无强度曲线：推进运行后，此处由复振幅传播逐槽生成
          </text>
        )}

        {/* 点击选槽 */}
        <rect
          x={PAD_L}
          y={PAD_T}
          width={plotW}
          height={plotH}
          fill="transparent"
          style={{ cursor: onSelectSlot ? 'crosshair' : 'default' }}
          onClick={slotFromEvent}
        />
      </svg>
      <div className="chart-legend">
        {series.map((s) => (
          <span key={s.nodeId} className="chart-legend-item">
            <i style={{ background: s.color }} />
            {s.label}
            <b className="chart-legend-max">峰值 {fmtAxis(Math.max(0, ...s.values))}</b>
          </span>
        ))}
      </div>
    </div>
  );
}
