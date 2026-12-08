import { cpus } from 'node:os';
import { app, type BrowserWindow } from 'electron';
import type { MonitorSnapshot } from '@shared/monitor';
import type { WorkerPool } from '../jobs/worker-pool';
import { probeFor } from './probe';
import { ResourceMonitor, type AppProcess } from './resource-monitor';

/**
 * Electron's own processes. CPU comes from `cumulativeCPUUsage` (seconds of
 * CPU time), turned into a share by the monitor itself: `percentCPUUsage` is
 * an average since the previous `getAppMetrics()` call by anyone. In Electron
 * 45 that figure is already divided by the number of processors (see
 * `App::GetAppMetrics`), so it is used as it is, as a share of the whole
 * computer, only when the cumulative time is missing.
 *
 * Memory is in KiB. On Windows, `privateBytes` (PrivateUsage: memory committed
 * for that process alone); elsewhere `workingSetSize`, the resident size, which
 * on Linux the monitor replaces with each process's own pages (see `probe.ts`).
 */
export function readAppProcesses(platform: NodeJS.Platform): AppProcess[] {
  return app.getAppMetrics().map((metric) => {
    const kib =
      platform === 'win32'
        ? (metric.memory.privateBytes ?? metric.memory.workingSetSize)
        : metric.memory.workingSetSize;
    const cumulative = metric.cpu.cumulativeCPUUsage;
    return {
      pid: metric.pid,
      type: metric.type,
      creationTime: metric.creationTime,
      cpuSeconds: typeof cumulative === 'number' && Number.isFinite(cumulative) ? cumulative : null,
      cpuPercent: metric.cpu.percentCPUUsage,
      memoryBytes: kib * 1024,
    };
  });
}

export interface AppResourceMonitor {
  monitor: ResourceMonitor;
  /** Follows a window: readings stop while it is minimised, hidden or gone. */
  attach(win: BrowserWindow): void;
}

export function createAppResourceMonitor(options: {
  pool: Pick<WorkerPool, 'processes'>;
  platform: NodeJS.Platform;
  send(snapshot: MonitorSnapshot): void;
}): AppResourceMonitor {
  let window: BrowserWindow | null = null;
  const monitor = new ResourceMonitor({
    appProcesses: () => readAppProcesses(options.platform),
    windowPid: () =>
      window && !window.isDestroyed() && !window.webContents.isDestroyed()
        ? window.webContents.getOSProcessId()
        : null,
    workers: () => options.pool.processes(),
    probe: probeFor(options.platform),
    // Every logical processor of the machine, as Task Manager counts them.
    cores: Math.max(1, cpus().length),
    emit: options.send,
  });

  return {
    monitor,
    attach(win) {
      window = win;
      const update = (): void =>
        monitor.setVisible(!win.isDestroyed() && win.isVisible() && !win.isMinimized());
      win.on('show', update);
      win.on('hide', update);
      win.on('minimize', update);
      win.on('restore', update);
      // A page that loads afresh asks again once it is up; one that crashed never will.
      win.webContents.on('did-start-navigation', (details) => {
        if (details.isMainFrame && !details.isSameDocument) monitor.setLevel('off');
      });
      win.webContents.on('render-process-gone', () => monitor.setLevel('off'));
      win.on('closed', () => {
        if (window === win) window = null;
        monitor.setVisible(false);
        monitor.setLevel('off');
      });
      update();
    },
  };
}
