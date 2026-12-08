const http = require('http'),
  fs = require('fs');
const { chromium } = require('playwright');
const html = fs.readFileSync('/home/claude/work/src/task-manager/src/prototypes/ui/index.html');
let tasks = [1, 2, 3, 4, 5].map((i) => ({
  id: i,
  title: 'Task ' + i,
  description: 'Sample description ' + i,
  status: ['todo', 'in_progress', 'done'][i % 3],
  deadline: '2026-12-31',
  created_at: 'x',
  updated_at: 'x',
}));
const srv = http
  .createServer((q, r) => {
    if (q.url === '/' || q.url === '/index.html') {
      r.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'public, max-age=3600',
      });
      return r.end(html);
    }
    if (q.url.startsWith('/api/tasks')) {
      r.writeHead(200, { 'content-type': 'application/json' });
      return r.end(JSON.stringify(tasks));
    }
    r.writeHead(404, { 'content-type': 'application/json' });
    r.end('{"error":"Route not found"}');
  })
  .listen(0, '127.0.0.1', async () => {
    const url = 'http://127.0.0.1:' + srv.address().port + '/';
    const b = await chromium.launch();
    const out = [];
    for (let i = 0; i < 7; i++) {
      const ctx = await b.newContext({
        viewport: { width: 412, height: 823 },
        deviceScaleFactor: 2.625,
        isMobile: true,
        userAgent:
          'Mozilla/5.0 (Linux; Android 11; moto g power (2022)) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36',
      });
      const p = await ctx.newPage();
      const cdp = await ctx.newCDPSession(p);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      await cdp.send('Network.enable');
      await cdp.send('Network.emulateNetworkConditions', {
        offline: false,
        latency: 150,
        downloadThroughput: (1.6 * 1024 * 1024) / 8,
        uploadThroughput: (750 * 1024) / 8,
      });
      const errors = [];
      p.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text());
      });
      p.on('pageerror', (e) => errors.push(String(e)));
      let bytes = 0,
        reqs = 0;
      p.on('response', async (r) => {
        reqs++;
        try {
          bytes += (await r.body()).length;
        } catch {}
      });
      await p.addInitScript(() => {
        window.__v = { cls: 0, lcp: 0, fcp: 0, tbt: 0 };
        new PerformanceObserver((l) => {
          for (const e of l.getEntries()) if (!e.hadRecentInput) window.__v.cls += e.value;
        }).observe({ type: 'layout-shift', buffered: true });
        new PerformanceObserver((l) => {
          for (const e of l.getEntries()) window.__v.lcp = e.startTime;
        }).observe({ type: 'largest-contentful-paint', buffered: true });
        new PerformanceObserver((l) => {
          for (const e of l.getEntries())
            if (e.name === 'first-contentful-paint') window.__v.fcp = e.startTime;
        }).observe({ type: 'paint', buffered: true });
        new PerformanceObserver((l) => {
          for (const e of l.getEntries()) if (e.duration > 50) window.__v.tbt += e.duration - 50;
        }).observe({ type: 'longtask', buffered: true });
      });
      await p.goto(url, { waitUntil: 'load' });
      await p.waitForSelector('#tasks li');
      await p.waitForTimeout(1500);
      const v = await p.evaluate(() => ({
        ...window.__v,
        items: document.querySelectorAll('#tasks li').length,
        nav: performance.getEntriesByType('navigation')[0].responseStart,
      }));
      out.push({ ...v, bytes, reqs, errors });
      await ctx.close();
    }
    const med = (k) => {
      const a = out.map((o) => o[k]).sort((x, y) => x - y);
      return a[Math.floor(a.length / 2)];
    };
    console.log(
      JSON.stringify(
        {
          runs: out.length,
          fcpMs: med('fcp'),
          lcpMs: med('lcp'),
          cls: med('cls'),
          tbtMs: med('tbt'),
          transferBytes: med('bytes'),
          requests: med('reqs'),
          ttfbMs: med('nav'),
          consoleErrors: out.flatMap((o) => o.errors),
          lcpAll: out.map((o) => Math.round(o.lcp)),
          fcpAll: out.map((o) => Math.round(o.fcp)),
        },
        null,
        1,
      ),
    );
    await b.close();
    srv.close();
  });
