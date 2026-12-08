import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createStaticApp } from '../../src/prototypes/static-app.js';

/**
 * Runs Lighthouse (mobile preset, simulated throttling) against the static prototype UI and
 * stores the full HTML/JSON report plus a short summary in reports/performance/.
 *
 *   npm run perf:lighthouse
 *
 * Needs Google Chrome or Chromium installed. Lighthouse itself is fetched on demand with npx
 * (not a project dependency). Run it on an idle machine; Lighthouse scores vary by a few points.
 */
const stamp = new Date().toISOString().replaceAll(':', '-');
const base = path.resolve('reports/performance', `lighthouse-${stamp}`);
fs.mkdirSync(path.dirname(base), { recursive: true });

const server = createStaticApp().listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const url = `http://127.0.0.1:${server.address().port}/`;

let status;
try {
  const result = spawnSync(
    'npx',
    [
      '--yes',
      'lighthouse@12',
      url,
      '--quiet',
      '--no-enable-error-reporting',
      '--chrome-flags=--headless=new',
      '--only-categories=performance,accessibility,best-practices,seo',
      '--output=json',
      '--output=html',
      `--output-path=${base}`,
    ],
    { stdio: 'inherit', shell: process.platform === 'win32' },
  );
  status = result.status ?? 1;

  const jsonFile = `${base}.report.json`;
  if (status === 0 && fs.existsSync(jsonFile)) {
    const report = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
    const score = (category) => Math.round((report.categories[category]?.score ?? 0) * 100);
    const metric = (id) => report.audits[id]?.displayValue;
    const summary = {
      generatedAt: new Date().toISOString(),
      lighthouseVersion: report.lighthouseVersion,
      url,
      formFactor: report.configSettings.formFactor,
      throttlingMethod: report.configSettings.throttlingMethod,
      scores: {
        performance: score('performance'),
        accessibility: score('accessibility'),
        bestPractices: score('best-practices'),
        seo: score('seo'),
      },
      metrics: {
        firstContentfulPaint: metric('first-contentful-paint'),
        largestContentfulPaint: metric('largest-contentful-paint'),
        totalBlockingTime: metric('total-blocking-time'),
        cumulativeLayoutShift: metric('cumulative-layout-shift'),
        speedIndex: metric('speed-index'),
        totalByteWeight: metric('total-byte-weight'),
      },
      problems: Object.values(report.audits)
        .filter(
          (audit) =>
            audit.score !== null && audit.score < 0.9 && audit.scoreDisplayMode !== 'notApplicable',
        )
        .map((audit) => ({
          id: audit.id,
          title: audit.title,
          score: audit.score,
          detail: audit.displayValue ?? null,
        })),
    };
    fs.writeFileSync(`${base}.summary.json`, `${JSON.stringify(summary, null, 2)}\n`);
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\nSaved ${base}.report.html\n`);
  } else {
    process.stderr.write('Lighthouse did not produce a report (is Chrome installed?)\n');
  }
} finally {
  server.closeAllConnections();
  server.close();
}
process.exit(status ?? 1);
