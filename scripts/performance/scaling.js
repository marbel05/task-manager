import { spawnSync } from 'node:child_process';
import path from 'node:path';

/**
 * Runs the load-test scaling matrix with the same parameters as the authoritative A/B runs
 * (5 s per repetition, 3 repetitions, 5,000 tasks unless stated) so the numbers are comparable.
 * Each configuration writes reports/performance/scaling-<name>-<timestamp>.json.
 *
 *   npm run perf:scaling
 *
 * Use the same machine state as for the A/B runs (Windows: High performance power plan, plugged in,
 * no other heavy applications). Results are summarized by `npm run perf:verify`.
 */
const loadTest = path.resolve('scripts/performance/load-test.js');
const matrix = [
  { name: 'scaling-c10', concurrency: 10, dataset: 5000 },
  { name: 'scaling-c20', concurrency: 20, dataset: 5000 },
  { name: 'scaling-c40', concurrency: 40, dataset: 5000 },
  { name: 'scaling-20k-c10', concurrency: 10, dataset: 20000 },
];

for (const { name, concurrency, dataset } of matrix) {
  const result = spawnSync(
    process.execPath,
    [
      loadTest,
      `--label=${name}`,
      `--concurrency=${concurrency}`,
      '--duration=5',
      `--dataset=${dataset}`,
      '--repetitions=3',
    ],
    { stdio: 'inherit' },
  );
  if (result.status !== 0) {
    process.stderr.write(`Scaling run ${name} failed with status ${result.status}\n`);
    process.exit(result.status ?? 1);
  }
}
