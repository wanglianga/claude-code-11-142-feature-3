// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import React from 'react';
import { createRoot } from 'react-dom/client';
import App from '../App';

async function waitFor(predicate: () => boolean, timeout = 10000, label = ''): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error(`等待条件超时${label ? `：${label}` : ''}`);
}

function findButton(container: HTMLElement, text: string): HTMLButtonElement {
  const btn = Array.from(container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes(text),
  ) as HTMLButtonElement | undefined;
  if (!btn) throw new Error(`找不到按钮：${text}`);
  return btn;
}

/** 等待运行时钟走到 T（nextSlot = T+1） */
async function waitRunDone(container: HTMLElement, T: number): Promise<void> {
  await waitFor(
    () => (container.textContent ?? '').includes(`下一槽 ${T + 1} / T=${T}`),
    15000,
    `run done T=${T}`,
  );
}

async function mountApp(): Promise<{ container: HTMLDivElement; unmount: () => void }> {
  // 每个测试从几何模式起步：jsdom 的 localStorage 在同文件用例间共享，
  // 上一用例切到脉冲模式后会让新挂载直接进入 PulseLab。
  try {
    localStorage.setItem('beam-lab-mode', 'ray');
  } catch {
    /* jsdom 异常环境忽略 */
  }
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  root.render(React.createElement(App));
  // 默认几何模式首启种子（受限容器内 IndexedDB + jsdom 启动较慢，给足等待）
  try {
    await waitFor(() => container.textContent?.includes('基准平板') ?? false, 20000, 'ray seed');
  } catch (e) {
    root.unmount();
    container.remove();
    throw e;
  }
  return {
    container,
    unmount: () => {
      root.unmount();
      container.remove();
    },
  };
}

async function enterPulseMode(container: HTMLElement): Promise<void> {
  findButton(container, '离散相干脉冲网络').click();
  await waitFor(() => container.textContent?.includes('马赫-曾德尔相干脉冲干涉仪') ?? false, 10000, 'pulse seed');
  await waitFor(() => container.querySelectorAll('g.pulse-node').length === 6, 10000, '6 nodes');
}

function setSelectValue(select: HTMLSelectElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')!.set!;
  setter.call(select, value);
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('离散相干脉冲网络 · 应用级集成（jsdom + IndexedDB）', () => {
  it('进入脉冲模式 → MZ 自动运行 → 守恒账/曲线图/选槽 IO/确认曲线', async () => {
    const { container, unmount } = await mountApp();
    try {
      await enterPulseMode(container);

      // 画布端口与曲线 SVG 就位（6 器件：BS×2×4 + 相移×2×2 + 探测×2×1 = 14 端口命中区）
      expect(container.querySelectorAll('[data-port-hit]').length).toBe(14);
      expect(container.querySelector('svg.pulse-chart')).toBeTruthy();
      expect(container.textContent).toContain('(a+ib)/√2');

      // 自动运行种子 MZ（T=8），等到时钟走完
      findButton(container, '自动运行').click();
      await waitRunDone(container, 8);

      // 守恒账：差值 ✓（≤1e-8），已探测 D2 累计 1（注入基数行也为 1，故额外校验曲线峰值）
      expect(container.textContent).toContain('总能量差');
      await waitFor(() => (container.textContent ?? '').includes('✓'), 5000, 'conservation check');

      // 两条探测曲线折线由传播帧生成，且含多个时槽点
      const polylines = container.querySelectorAll('svg.pulse-chart polyline');
      expect(polylines.length).toBe(2);
      await waitFor(
        () => Array.from(polylines).some((p) => (p.getAttribute('points') ?? '').split(' ').length > 3),
        5000,
        'chart multi-point',
      );
      const legend = container.querySelector('.chart-legend')?.textContent ?? '';
      expect(legend).toContain('探测 D2（出2）');
      expect(legend).toContain('峰值 1');

      // 选槽检视卡片：6 个器件都有 IO
      await waitFor(() => container.querySelectorAll('.io-card').length === 6, 5000, 'io cards');
      expect(container.textContent).toContain('查看时槽 t =');

      // 工作台账记录了空槽访问与器件处理
      expect(container.textContent).toContain('空槽访问');
      expect(container.textContent).toContain('器件处理次数');

      // 保存确认曲线 → 曲线列表出现并处于查看态
      findButton(container, '保存确认曲线').click();
      await waitFor(() => container.querySelectorAll('.curve-list li').length === 1, 8000, 'curve saved');
      expect(container.querySelector('.curve-list li.viewing')).toBeTruthy();

      // 运行记录已落盘
      expect(container.textContent).toContain('运行记录（1）');

      // 切回几何模式
      findButton(container, '几何分光台').click();
      await waitFor(() => container.textContent?.includes('基准平板') ?? false, 8000, 'back to ray');
    } finally {
      unmount();
    }
  });

  it('连线 cardinality 守卫：点击已占用端口给出中文提示且不新增线；刷新后恢复运行', async () => {
    const first = await mountApp();
    try {
      await enterPulseMode(first.container);
      const wiresBefore = first.container.querySelectorAll('.pulse-wire-group').length;

      // bs1.o1 已有出线 w-u1：点该输出端（armed），等待 React 提交接线态
      const outPort = first.container.querySelector('[data-port-key="bs1::o1"]') as SVGCircleElement;
      expect(outPort).toBeTruthy();
      outPort.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      await waitFor(() => (first.container.textContent ?? '').includes('已选择输出端'), 5000, 'armed output');

      // 再点已被 w-u1 占用的 ps1.in 输入端（真实点击是两个独立事件，之间有渲染提交）
      const inPort = first.container.querySelector('[data-port-key="ps1::in"]') as SVGCircleElement;
      expect(inPort).toBeTruthy();
      inPort.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));

      await waitFor(() => (first.container.textContent ?? '').includes('已有连线'), 5000, 'wire guard notice');
      expect(first.container.querySelectorAll('.pulse-wire-group').length).toBe(wiresBefore);
    } finally {
      first.unmount();
    }

    // 重新挂载（模拟刷新）：脉冲网络与已完成运行从 IndexedDB 恢复，IO 卡片回来
    const second = await mountApp();
    try {
      await enterPulseMode(second.container);
      await waitFor(() => second.container.querySelectorAll('.io-card').length === 6, 10000, 'restored run frames');
      expect(second.container.textContent).toContain('运行记录（');
    } finally {
      second.unmount();
    }
  });

  it('载入 φ=180° 预设 → 单步后运行中把下臂相位改回 0，事件作用于后续槽并按 0 相位传播', async () => {
    const { container, unmount } = await mountApp();
    try {
      await enterPulseMode(container);

      // 载入 mz-pi 预设（受控 select）
      const presetSelect = Array.from(container.querySelectorAll('select')).find((s) =>
        Array.from(s.options).some((o) => o.value === 'mz-pi'),
      ) as HTMLSelectElement;
      expect(presetSelect).toBeTruthy();
      setSelectValue(presetSelect, 'mz-pi');
      await waitFor(() => container.textContent?.includes('一支乘 -1（互换）') ?? false, 8000, 'pi preset loaded');

      // 先单槽推进 t=0（创建 T=8 运行）
      findButton(container, '单槽推进').click();
      await waitFor(() => (container.textContent ?? '').includes('下一槽 1 / T=8'), 8000, 'step t0');

      // 选中下臂相移器节点（派发 pointerdown 触发 React 选择）
      const ps2 = Array.from(container.querySelectorAll('g.pulse-node')).find((g) =>
        g.textContent?.includes('下臂相移'),
      ) as SVGGElement;
      expect(ps2).toBeTruthy();
      ps2.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
      await waitFor(() => (container.textContent ?? '').includes('运行中修改相位会作为相位事件'), 8000, 'phase editor');

      // 把 φ 从 180 改为 0：在 nextSlot=1 追加相位事件，t=1 起生效
      const phiLabel = Array.from(container.querySelectorAll('label.num-field')).find((l) =>
        l.textContent?.includes('相移 φ'),
      ) as HTMLLabelElement;
      const phiInput = phiLabel.querySelector('input') as HTMLInputElement;
      expect(phiInput.value).toBe('180');
      setInputValue(phiInput, '0');

      // 运行剩余槽到 T=8
      findButton(container, '继续自动运行').click();
      await waitRunDone(container, 8);

      // 相位事件生效后的曲线 = 双 0 相位：D1 峰值 0、D2 峰值 1（而非 180 预设的互换）
      const legend = container.querySelector('.chart-legend')?.textContent ?? '';
      expect(legend).toMatch(/探测 D1（出1）[\s\S]*峰值 0/);
      expect(legend).toMatch(/探测 D2（出2）[\s\S]*峰值 1/);
      await waitFor(() => (container.textContent ?? '').includes('✓'), 5000, 'conservation');
      expect(container.textContent).toContain('运行记录（');
    } finally {
      unmount();
    }
  });
});
