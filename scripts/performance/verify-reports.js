import fs from 'node:fs';
import path from 'node:path';

/**
 * Recomputes every documented performance figure from the primary JSON reports and checks that
 * the documentation states the same values. It has no dependencies and does not run any benchmark;
 * it never modifies the primary reports. Output: reports/performance/reconciliation-*.json.
 *
 * Three data sets are reconciled:
 *   1. legacy   - first audit pass, Node.js 22.16.0 (baseline-final-*, load-2026-12-06T15-02-*).
 *   2. node24   - authoritative A/B: three interleaved rounds of three repetitions per side on
 *                 Node.js 24 with the High-performance power plan (ab-baseline-r*, ab-after-r*).
 *   3. exploratory Node 24 scaling runs and PostgreSQL EXPLAIN reports (if present).
 */
const dir = path.resolve('reports/performance');
const read = (name) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
const exists = (name) => fs.existsSync(path.join(dir, name));
const find = (pattern) =>
  fs
    .readdirSync(dir)
    .filter((name) => pattern.test(name))
    .sort();
const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
const stdev = (values) => {
  const average = mean(values);
  return Math.sqrt(values.reduce((sum, v) => sum + (v - average) ** 2, 0) / (values.length - 1));
};
const round = (value, digits = 2) => Number(value.toFixed(digits));
const MIB = 1024 * 1024;
const PROFILE_NOTE =
  'Self-time share of leaf frames. Native better-sqlite3 work is attributed to the calling JS ' +
  'frame, and the server and load client share one process.';
const RUNTIME_NOTE =
  'Recomputed from primary reports; the benchmark runtime is recorded per report and is not ' +
  'the verifier runtime.';

const databaseBusyMs = (run) =>
  Object.values(run.databaseOperationMs).reduce((sum, op) => sum + op.count * op.mean, 0);

const metrics = {
  rps: (run) => run.rps,
  meanMs: (run) => run.latencyMs.mean,
  p50Ms: (run) => run.latencyMs.p50,
  p95Ms: (run) => run.latencyMs.p95,
  p99Ms: (run) => run.latencyMs.p99,
  cpuMs: (run) => run.cpu.totalMs,
  cpuUtilizationPercent: (run) => (run.cpu.totalMs / run.elapsedMs) * 100,
  databaseBusyPercentOfWall: (run) => (databaseBusyMs(run) / run.elapsedMs) * 100,
  rssAfterMiB: (run) => run.memory.rssAfter / MIB,
  peakHeapMiB: (run) => run.memory.peakHeapUsed / MIB,
  eventLoopP95Ms: (run) => run.eventLoopDelayMs.p95,
  findAllMeanMs: (run) => run.databaseOperationMs.findAll.mean,
  writeP95Ms: (run) =>
    Math.max(
      run.databaseOperationMs.create.p95,
      run.databaseOperationMs.update.p95,
      run.databaseOperationMs.remove.p95,
    ),
  errors: (run) => run.errors,
};

function summarizeRuns(label, files, runs, runtime, configuration) {
  const summary = { label, files, runtime, configuration, runCount: runs.length, metrics: {} };
  for (const [name, pick] of Object.entries(metrics)) {
    const values = runs.map(pick);
    summary.metrics[name] = {
      runs: values.map((value) => round(value)),
      mean: round(mean(values)),
      stdev: round(values.length > 1 ? stdev(values) : 0),
    };
  }
  return summary;
}

function summarize(file) {
  const report = read(file);
  return summarizeRuns(file, [file], report.runs, report.runtime, report.configuration);
}

function pooled(label, pattern) {
  const files = find(pattern);
  const reports = files.map(read);
  const runtimes = [...new Set(reports.map((report) => report.runtime))];
  return summarizeRuns(
    label,
    files,
    reports.flatMap((report) => report.runs),
    runtimes.join(','),
    reports[0]?.configuration,
  );
}

/** Exact two-sided permutation test on the difference of means (all C(n, n/2) splits). */
function permutationP(a, b) {
  const all = [...a, ...b];
  const n = all.length;
  const k = a.length;
  const observed = Math.abs(mean(b) - mean(a));
  const total = all.reduce((sum, value) => sum + value, 0);
  let extreme = 0;
  let splits = 0;
  for (let mask = 0; mask < 1 << n; mask += 1) {
    let bits = 0;
    let sumA = 0;
    for (let i = 0; i < n; i += 1) {
      if (mask & (1 << i)) {
        bits += 1;
        sumA += all[i];
      }
    }
    if (bits === k) {
      splits += 1;
      const difference = Math.abs((total - sumA) / (n - k) - sumA / k);
      if (difference >= observed - 1e-9) {
        extreme += 1;
      }
    }
  }
  return { splits, p: round(extreme / splits, 4) };
}

// ---------------------------------------------------------------- 1. legacy (Node.js 22.16.0)
const baseline = summarize('baseline-final-2026-12-06T14-58-04.718Z.json');
const after = summarize('load-2026-12-06T15-02-54.044Z.json');
const change = {};
for (const name of Object.keys(metrics)) {
  const before = baseline.metrics[name].mean;
  const now = after.metrics[name].mean;
  change[name] = before === 0 ? null : round(((now - before) / before) * 100, 1);
}

const plan = read('sqlite-query-plan.json').experimentalIndex.benchmark;
const experiment = {};
for (const key of ['withoutIndex', 'withIndex']) {
  const { runsMs, iterations, meanMs } = plan[key];
  experiment[key] = {
    iterationsPerRun: iterations,
    runs: runsMs.length,
    recomputedMeanMs: round(mean(runsMs), 3),
    storedMeanMs: meanMs,
    meanMsPerQuery: round(mean(runsMs) / iterations, 3),
  };
}
experiment.slowerPercent = round(
  ((experiment.withIndex.recomputedMeanMs - experiment.withoutIndex.recomputedMeanMs) /
    experiment.withoutIndex.recomputedMeanMs) *
    100,
  1,
);

function profileShares(file) {
  const profile = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
  const frames = new Map(profile.nodes.map((node) => [node.id, node.callFrame]));
  const ticks = new Map();
  for (const sample of profile.samples) {
    const frame = frames.get(sample);
    const source = frame.url.includes('node_modules/')
      ? frame.url.split('node_modules/')[1]
      : path.basename(frame.url);
    const key = `${frame.functionName || '(anonymous)'} @ ${source}`;
    ticks.set(key, (ticks.get(key) ?? 0) + 1);
  }
  const share = (count) => round((count / profile.samples.length) * 100, 1);
  const top = [...ticks.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
  return {
    file,
    samples: profile.samples.length,
    note: PROFILE_NOTE,
    topSelfFrames: top.map(([frame, count]) => ({ frame, selfPercent: share(count) })),
  };
}

// ---------------------------------------------------------------- 2. Node.js 24 A/B
const hasNode24 =
  find(/^ab-baseline-r\d+-.*\.json$/).length > 0 && find(/^ab-after-r\d+-.*\.json$/).length > 0;
let node24 = null;
if (hasNode24) {
  const before = pooled('node24-baseline (clean HEAD bc06689)', /^ab-baseline-r\d+-.*\.json$/);
  const now = pooled(
    'node24-after (working copy with packages/task-repository)',
    /^ab-after-r\d+-.*\.json$/,
  );
  const rawBefore = find(/^ab-baseline-r\d+-.*\.json$/).flatMap((f) => read(f).runs);
  const rawAfter = find(/^ab-after-r\d+-.*\.json$/).flatMap((f) => read(f).runs);
  const comparison = {};
  for (const [name, pick] of Object.entries(metrics)) {
    const x = rawBefore.map(pick);
    const y = rawAfter.map(pick);
    const delta = mean(x) === 0 ? null : round(((mean(y) - mean(x)) / mean(x)) * 100, 1);
    comparison[name] = {
      changePercent: delta,
      permutationTest: stdev(x) + stdev(y) === 0 ? null : permutationP(x, y),
    };
  }
  // Warm-up effect: repetition 1 of every 3-run report versus repetitions 2 and 3.
  const byRepetition = (runs, repetition) =>
    runs.filter((run) => run.repetition === repetition).map((run) => run.rps);
  node24 = {
    runtime: before.runtime,
    method:
      'Baseline and after interleaved (baseline r1, after r1, baseline r2, ...), each report is ' +
      'three 5 s repetitions, 20 workers, 5,000 tasks; Windows power plan High performance.',
    before,
    after: now,
    comparison,
    rpsByRepetition: {
      baseline: [1, 2, 3].map((r) => round(mean(byRepetition(rawBefore, r)))),
      after: [1, 2, 3].map((r) => round(mean(byRepetition(rawAfter, r)))),
    },
  };
}

// 2b. Node 24 CPU profiles of the second run (only if the .cpuprofile files were copied here).
const node24Profiles = {};
for (const [side, file] of [
  ['baseline', 'baseline-node24-run2.cpuprofile'],
  ['after', 'after-node24-run2.cpuprofile'],
]) {
  node24Profiles[side] = exists(file)
    ? profileShares(file)
    : { file, skipped: 'profile file not present in reports/performance' };
}

// ---------------------------------------------------------------- 3. exploratory + PostgreSQL
const exploratory = {};
const exploratoryFiles = [
  ['baselineBalancedPlan', /^baseline-node24-2026.*\.json$/],
  ['afterBalancedPlan', /^after-node24-2026.*\.json$/],
  ['afterBalancedPlanC10', /^after-node24-c10-.*\.json$/],
  ['afterBalancedPlanC40', /^after-node24-c40-.*\.json$/],
  ['afterBalancedPlan20k', /^after-node24-20k-.*\.json$/],
];
for (const [name, pattern] of exploratoryFiles) {
  const [file] = find(pattern);
  if (file) {
    const summary = summarize(file);
    exploratory[name] = {
      file,
      configuration: summary.configuration,
      rps: summary.metrics.rps,
      p95Ms: summary.metrics.p95Ms,
      findAllMeanMs: summary.metrics.findAllMeanMs,
      eventLoopP95Ms: summary.metrics.eventLoopP95Ms,
    };
  }
}

const scaling = {};
for (const file of find(/^scaling-.*\.json$/)) {
  const summary = summarize(file);
  scaling[file] = {
    configuration: summary.configuration,
    runtime: summary.runtime,
    rps: summary.metrics.rps,
    p95Ms: summary.metrics.p95Ms,
    findAllMeanMs: summary.metrics.findAllMeanMs,
    eventLoopP95Ms: summary.metrics.eventLoopP95Ms,
  };
}

// Output of `npm run perf:explain` (Node script against a disposable Docker PostgreSQL), if run.
const dockerExplain = {};
for (const file of find(/^postgres-explain-20.*\.json$/)) {
  const report = read(file);
  dockerExplain[file] = {
    server: report.server,
    datasetRows: report.datasetRows,
    executionTimeMs: Object.fromEntries(
      Object.entries(report.statements).map(([name, s]) => [name, round(s.executionTimeMs, 3)]),
    ),
    poolWait: report.poolWait,
  };
}

let postgres = null;
const [postgresFile] = find(/^postgres-explain-pg16-.*\.json$/).reverse();
if (postgresFile) {
  const report = read(postgresFile);
  postgres = { file: postgresFile, server: report.server, config: report.config, datasets: {} };
  for (const [rows, data] of Object.entries(report.datasets)) {
    postgres.datasets[rows] = {
      rowCounts: data.rowCounts,
      sizeBytes: data.sizes,
      executionMedianMs: Object.fromEntries(
        Object.entries(data.statements).map(([name, s]) => [
          name,
          round(s.executionTimeMs.median, 3),
        ]),
      ),
      topNode: Object.fromEntries(
        Object.entries(data.statements).map(([name, s]) => [name, s.nodes[0]['Node Type']]),
      ),
    };
  }
  const small = postgres.datasets['5000']?.executionMedianMs;
  const large = postgres.datasets['20000']?.executionMedianMs;
  if (small && large) {
    postgres.growthFactor5kTo20k = Object.fromEntries(
      Object.keys(small).map((name) => [name, round(large[name] / small[name], 2)]),
    );
  }
}

// ---------------------------------------------------------------- documentation checks
const docs = ['standards/spec.md', 'standards/architecture-audit.md', 'DEFENSE.md'];
const noIndex = experiment.withoutIndex.recomputedMeanMs.toFixed(2);
const withIndex = experiment.withIndex.recomputedMeanMs.toFixed(2);
const eventLoop = `${change.eventLoopP95Ms.toFixed(1)}%`;
const docChecks = [];
function expectText(doc, text, shouldContain) {
  const present = fs.readFileSync(doc, 'utf8').includes(text);
  docChecks.push({ doc, text, shouldContain, present });
}
for (const doc of docs) {
  expectText(doc, noIndex, true);
  expectText(doc, withIndex, true);
}
const staleClaims = [
  'from about 579 ms to 680 ms',
  'compared with 23.3% in the final profile',
  '23.3% after extraction',
  '14.5% after extraction',
  '-13.9%',
  'no Node.js 24 benchmark exists yet',
  'No PostgreSQL results exist',
  'Node 24 verification remains outstanding',
  'were not measured in this environment because no PostgreSQL server',
];
for (const doc of [...docs, 'reports/performance/README.md']) {
  for (const claim of staleClaims) {
    expectText(doc, claim, false);
  }
}
expectText('standards/architecture-audit.md', eventLoop, true);
expectText('standards/architecture-audit.md', '14.6% after extraction', true);
expectText('DEFENSE.md', '14.6% after extraction', true);
if (node24) {
  for (const doc of docs) {
    for (const key of ['rps', 'p95Ms', 'p99Ms']) {
      expectText(doc, node24.before.metrics[key].mean.toFixed(2), true);
      expectText(doc, node24.after.metrics[key].mean.toFixed(2), true);
    }
  }
}
if (postgres) {
  const large = postgres.datasets['20000']?.executionMedianMs;
  for (const doc of docs) {
    if (large) {
      expectText(doc, large.list.toFixed(2), true);
    }
  }
}
const failures = docChecks.filter((check) => check.present !== check.shouldContain);

const result = {
  generatedAt: new Date().toISOString(),
  verifierRuntime: process.version,
  note: RUNTIME_NOTE,
  legacyNode22: {
    baseline,
    after,
    changePercentMeanOfRuns: change,
  },
  node24,
  node24Profiles,
  node24ExploratoryBalancedPowerPlan: exploratory,
  node24Scaling: scaling,
  postgresDockerExplain: dockerExplain,
  postgresExplain: postgres,
  sqliteIndexExperiment: experiment,
  cpuProfilesNode22: {
    baseline: profileShares('baseline-final.cpuprofile'),
    after: profileShares('after-final.cpuprofile'),
  },
  documentationChecks: docChecks,
  ok: failures.length === 0,
};
const output = path.join(dir, `reconciliation-${result.generatedAt.slice(0, 10)}.json`);
fs.writeFileSync(output, `${JSON.stringify(result, null, 2)}\n`);
const summary = {
  ok: result.ok,
  failures,
  node24Comparison:
    node24 &&
    Object.fromEntries(
      ['rps', 'p95Ms', 'p99Ms', 'cpuUtilizationPercent', 'databaseBusyPercentOfWall'].map((key) => [
        key,
        {
          before: node24.before.metrics[key].mean,
          after: node24.after.metrics[key].mean,
          ...node24.comparison[key],
        },
      ]),
    ),
  postgres: postgres?.growthFactor5kTo20k,
};
process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
process.stdout.write(`Saved ${output}\n`);
process.exit(result.ok ? 0 : 1);
