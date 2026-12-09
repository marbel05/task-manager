import process from 'node:process';
import { setInterval } from 'node:timers';
import { monitorEventLoopDelay } from 'node:perf_hooks';

/**
 * Preloaded into the server process by `load-test.js --rate` (node --import). It does not change
 * the application: when the process has an IPC channel it answers `probe:begin` / `probe:end`
 * messages with CPU time, memory and event-loop delay of the server process itself.
 */
if (typeof process.send === 'function') {
  const eventLoop = monitorEventLoopDelay({ resolution: 10 });
  eventLoop.enable();
  let cpuBefore = process.cpuUsage();
  let memoryBefore = process.memoryUsage();
  let peakRss = memoryBefore.rss;
  let peakHeapUsed = memoryBefore.heapUsed;

  const sample = () => {
    const memory = process.memoryUsage();
    peakRss = Math.max(peakRss, memory.rss);
    peakHeapUsed = Math.max(peakHeapUsed, memory.heapUsed);
  };
  setInterval(sample, 50).unref();

  process.on('message', (message) => {
    if (message?.type === 'probe:begin') {
      eventLoop.reset();
      cpuBefore = process.cpuUsage();
      memoryBefore = process.memoryUsage();
      peakRss = memoryBefore.rss;
      peakHeapUsed = memoryBefore.heapUsed;
      process.send({ type: 'probe:ready' });
    } else if (message?.type === 'probe:end') {
      sample();
      const cpu = process.cpuUsage(cpuBefore);
      const memoryAfter = process.memoryUsage();
      const ms = (nanoseconds) => Number((nanoseconds / 1e6).toFixed(3));
      process.send({
        type: 'probe:result',
        cpu: {
          userMs: Number((cpu.user / 1000).toFixed(2)),
          systemMs: Number((cpu.system / 1000).toFixed(2)),
          totalMs: Number(((cpu.user + cpu.system) / 1000).toFixed(2)),
        },
        memory: {
          rssBefore: memoryBefore.rss,
          rssAfter: memoryAfter.rss,
          peakRss,
          heapUsedBefore: memoryBefore.heapUsed,
          heapUsedAfter: memoryAfter.heapUsed,
          peakHeapUsed,
          heapTotalAfter: memoryAfter.heapTotal,
        },
        eventLoopDelayMs: {
          mean: ms(eventLoop.mean),
          p95: ms(eventLoop.percentile(95)),
          max: ms(eventLoop.max),
        },
      });
    }
  });
}
