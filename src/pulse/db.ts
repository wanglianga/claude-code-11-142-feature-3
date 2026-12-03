/**
 * 离散相干脉冲网络的 IndexedDB 落盘层。
 *
 * 与几何分光台使用的 beam-splitting-lab 库完全分开（独立库 pulse-coherent-lab），
 * 三类数据分库存放：
 * - networks：网络定义（布网、延迟/相位、注入）；
 * - runs    ：运行时槽记录（SlotFrame 序列 + 台账 + 相位事件），改线只产生新运行；
 * - curves  ：确认曲线（探测端强度时间序列 + 能量账快照）。
 * - meta    ：当前打开的网络 / 运行 id 等应用状态。
 */
import type { PulseCurveRecord, PulseNetwork, PulseRunRecord } from './types';

const DB_NAME = 'pulse-coherent-lab';
const DB_VERSION = 1;
const STORE_NETWORKS = 'networks';
const STORE_RUNS = 'runs';
const STORE_CURVES = 'curves';
const STORE_META = 'meta';

export interface PulseAppMeta {
  key: 'pulse-app';
  currentNetworkId: string | null;
  currentRunId: string | null;
  T: number;
  mode?: string;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NETWORKS)) {
        db.createObjectStore(STORE_NETWORKS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_RUNS)) {
        const s = db.createObjectStore(STORE_RUNS, { keyPath: 'runId' });
        s.createIndex('networkId', 'networkId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_CURVES)) {
        const s = db.createObjectStore(STORE_CURVES, { keyPath: 'id' });
        s.createIndex('networkId', 'networkId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(store, mode);
        const req = fn(t.objectStore(store));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }),
  );
}

// ---- networks ----
export function putPulseNetwork(net: PulseNetwork): Promise<void> {
  return tx(STORE_NETWORKS, 'readwrite', (s) => s.put(net)).then(() => undefined);
}
export function getPulseNetwork(id: string): Promise<PulseNetwork | undefined> {
  return tx(STORE_NETWORKS, 'readonly', (s) => s.get(id) as IDBRequest<PulseNetwork | undefined>);
}
export function listPulseNetworks(): Promise<PulseNetwork[]> {
  return tx(STORE_NETWORKS, 'readonly', (s) => s.getAll() as IDBRequest<PulseNetwork[]>);
}
export async function deletePulseNetwork(id: string): Promise<void> {
  await tx(STORE_NETWORKS, 'readwrite', (s) => s.delete(id));
  const runs = await listPulseRuns(id);
  await Promise.all(runs.map((r) => deletePulseRun(r.runId)));
  const curves = await listPulseCurves(id);
  await Promise.all(curves.map((c) => deletePulseCurve(c.id)));
}

// ---- runs ----
export function putPulseRun(rec: PulseRunRecord): Promise<void> {
  return tx(STORE_RUNS, 'readwrite', (s) => s.put(rec)).then(() => undefined);
}
export function getPulseRun(runId: string): Promise<PulseRunRecord | undefined> {
  return tx(STORE_RUNS, 'readonly', (s) => s.get(runId) as IDBRequest<PulseRunRecord | undefined>);
}
export function listPulseRuns(networkId?: string): Promise<PulseRunRecord[]> {
  if (!networkId) {
    return tx(STORE_RUNS, 'readonly', (s) => s.getAll() as IDBRequest<PulseRunRecord[]>);
  }
  return openDb().then(
    (db) =>
      new Promise<PulseRunRecord[]>((resolve, reject) => {
        const t = db.transaction(STORE_RUNS, 'readonly');
        const req = t.objectStore(STORE_RUNS).index('networkId').getAll(networkId) as IDBRequest<PulseRunRecord[]>;
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }),
  );
}
export function deletePulseRun(runId: string): Promise<void> {
  return tx(STORE_RUNS, 'readwrite', (s) => s.delete(runId)).then(() => undefined);
}

// ---- curves ----
export function putPulseCurve(rec: PulseCurveRecord): Promise<void> {
  return tx(STORE_CURVES, 'readwrite', (s) => s.put(rec)).then(() => undefined);
}
export function listPulseCurves(networkId?: string): Promise<PulseCurveRecord[]> {
  if (!networkId) {
    return tx(STORE_CURVES, 'readonly', (s) => s.getAll() as IDBRequest<PulseCurveRecord[]>);
  }
  return openDb().then(
    (db) =>
      new Promise<PulseCurveRecord[]>((resolve, reject) => {
        const t = db.transaction(STORE_CURVES, 'readonly');
        const req = t.objectStore(STORE_CURVES).index('networkId').getAll(networkId) as IDBRequest<PulseCurveRecord[]>;
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }),
  );
}
export function deletePulseCurve(id: string): Promise<void> {
  return tx(STORE_CURVES, 'readwrite', (s) => s.delete(id)).then(() => undefined);
}

// ---- meta ----
export async function getPulseMeta(): Promise<PulseAppMeta> {
  const meta = await tx(STORE_META, 'readonly', (s) =>
    s.get('pulse-app') as IDBRequest<PulseAppMeta | undefined>,
  );
  return meta ?? { key: 'pulse-app', currentNetworkId: null, currentRunId: null, T: 8 };
}
export function putPulseMeta(meta: PulseAppMeta): Promise<void> {
  return tx(STORE_META, 'readwrite', (s) => s.put(meta)).then(() => undefined);
}

/** 维护：清空脉冲库全部数据 */
export async function wipePulseAll(): Promise<void> {
  const db = await openDb();
  await Promise.all(
    [STORE_NETWORKS, STORE_RUNS, STORE_CURVES, STORE_META].map(
      (name) =>
        new Promise<void>((resolve, reject) => {
          const t = db.transaction(name, 'readwrite');
          const req = t.objectStore(name).clear();
          req.onsuccess = () => resolve();
          req.onerror = () => reject(req.error);
        }),
    ),
  );
}
