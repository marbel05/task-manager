import { mkdtempSync, mkdirSync, rmSync, writeFileSync, chmodSync, readFileSync } from 'node:fs';
import { describe, expect, test } from '@jest/globals';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function createCommandMocks({
  candidateHealth = 'ok',
  previousHealth = 'ok',
  versionSha = 'release-sha',
  existing = 'task-manager-staging-green,task-manager-staging-blue',
  deployFail = '0',
} = {}) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'task-manager-deploy-test-'));
  const bin = path.join(directory, 'bin');
  const log = path.join(directory, 'commands.log');
  mkdirSync(bin);

  const writeMock = (name, contents) => {
    const filename = path.join(bin, name);
    writeFileSync(filename, contents);
    chmodSync(filename, 0o755);
  };

  // One curl mock serves both the Render API and the slots' /health and /version.
  writeMock(
    'curl',
    `#!/usr/bin/env bash
url=""; method="GET"; body=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    -X) method="$2"; shift 2 ;;
    -d) body="$2"; shift 2 ;;
    -H|--max-time) shift 2 ;;
    -*) shift ;;
    *) url="$1"; shift ;;
  esac
done
if [[ "$url" == https://api.render.com/* ]]; then
  printf 'curl %s %s\\n' "$method" "$url" >> "$MOCK_LOG"
  path="\${url#https://api.render.com/v1}"
  if [[ "$method" == "GET" && "$path" == /services\\?name=* ]]; then
    name="\${path#/services?name=}"; name="\${name%%&*}"
    if [[ ",$MOCK_EXISTING," == *",$name,"* ]]; then
      printf '[{"service":{"id":"srv-%s","name":"%s"}}]' "$name" "$name"
    else
      printf '[]'
    fi
  elif [[ "$method" == "GET" && "$path" == */deploys\\?limit=1 ]]; then
    printf '[{"deploy":{"status":"live"}}]'
  elif [[ "$method" == "GET" && "$path" == /services/srv-* ]]; then
    name="\${path#/services/srv-}"
    printf '{"serviceDetails":{"url":"https://%s.onrender.com"}}' "$name"
  elif [[ "$method" == "POST" && "$path" == */deploys && "$MOCK_DEPLOY_FAIL" == "1" ]]; then
    echo 'curl: (22) The requested URL returned error: 403' >&2; exit 22
  elif [[ "$method" == "POST" && "$path" == /services ]]; then
    name="$(printf '%s' "$body" | sed -n 's/.*"name":"\\([^"]*\\)".*/\\1/p')"
    printf '{"service":{"id":"srv-%s","name":"%s"}}' "$name" "$name"
  else
    printf '{}'
  fi
  exit 0
fi
printf 'curl %s\\n' "$url" >> "$MOCK_LOG"
if [[ "$url" == */health ]]; then
  if [[ "$url" == *task-manager-staging-blue* && "$MOCK_CANDIDATE_HEALTH" == "fail" ]]; then exit 22; fi
  if [[ "$url" == *task-manager-staging-green* && "$MOCK_PREVIOUS_HEALTH" == "fail" ]]; then exit 22; fi
  printf '{"status":"ok"}'
elif [[ "$url" == */version ]]; then
  if [[ "$url" == *task-manager-staging-blue* ]]; then
    printf '{"sha":"%s"}' "$MOCK_VERSION_SHA"
  else
    printf '{"sha":"previous-sha"}'
  fi
else
  exit 2
fi
`,
  );
  writeMock(
    'npx',
    `#!/usr/bin/env bash
printf 'npx %s\\n' "$*" >> "$MOCK_LOG"
cat >/dev/null || true
`,
  );
  writeMock(
    'gh',
    `#!/usr/bin/env bash
printf 'gh %s\\n' "$*" >> "$MOCK_LOG"
if [[ "$1 $2" == "variable get" ]]; then printf 'blue\\n'; fi
`,
  );
  writeMock('sleep', '#!/usr/bin/env bash\nexit 0\n');

  return {
    directory,
    log,
    env: {
      ...process.env,
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      MOCK_LOG: log,
      MOCK_EXISTING: existing,
      MOCK_DEPLOY_FAIL: deployFail,
      MOCK_CANDIDATE_HEALTH: candidateHealth,
      MOCK_PREVIOUS_HEALTH: previousHealth,
      MOCK_VERSION_SHA: versionSha,
      RENDER_API_KEY: 'test-render-key',
      RENDER_OWNER_ID: 'usr-test',
      DATABASE_URL: 'postgresql://example.invalid/test',
      GHCR_IMAGE: 'ghcr.io/example/task-manager:release-sha',
      RELEASE_SHA: 'release-sha',
      DEPLOY_ENV: 'staging',
      STAGING_ACTIVE_COLOR: 'green',
      CF_API_TOKEN: 'test-cf-token',
      CF_ACCOUNT_ID: 'test-account',
      ORIGIN_AUTH_TOKEN: 'test-origin-token',
      GH_TOKEN: 'test-gh-token',
    },
    cleanup() {
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

function runScript(script, env) {
  const mockBin = env.PATH.split(path.delimiter)[0];
  return spawnSync(
    'bash',
    [
      '-c',
      'export PATH="$(cygpath -u "$MOCK_BIN"):$PATH"; exec bash "$1"',
      'bash',
      path.join(projectRoot, 'scripts', script),
    ],
    {
      cwd: projectRoot,
      env: { ...env, MOCK_BIN: mockBin },
      encoding: 'utf8',
    },
  );
}

// The scripts are exercised with mock executables on PATH, which needs a POSIX shell.
// Windows (WSL/Git Bash) cannot run them reliably, so they run on Linux/macOS and in CI.
const describePosix = process.platform === 'win32' ? describe.skip : describe;

describePosix('blue-green deployment and rollback scripts (Render API)', () => {
  const shellTest =
    spawnSync('bash', ['--version'], { stdio: 'ignore' }).status === 0 ? test : test.skip;

  shellTest('bootstraps the first blue slot when no active color exists', () => {
    const mock = createCommandMocks({ existing: '' });
    try {
      const result = runScript('deploy-blue-green.sh', {
        ...mock.env,
        STAGING_ACTIVE_COLOR: '',
      });
      expect(result.status).toBe(0);
      const calls = readFileSync(mock.log, 'utf8').trim().split('\n');
      expect(calls.some((line) => line === 'curl POST https://api.render.com/v1/services')).toBe(
        true,
      );
      const health = calls.findIndex((line) =>
        line.includes('curl https://task-manager-staging-blue.onrender.com/health'),
      );
      const version = calls.findIndex((line) =>
        line.includes('curl https://task-manager-staging-blue.onrender.com/version'),
      );
      const worker = calls.findIndex((line) => line.includes('npx --yes wrangler@4 deploy'));
      expect(health).toBeGreaterThan(-1);
      expect(version).toBeGreaterThan(health);
      expect(worker).toBeGreaterThan(version);
      expect(
        calls.some((line) =>
          line.includes('gh variable set STAGING_ACTIVE_COLOR --env staging --body blue'),
        ),
      ).toBe(true);
    } finally {
      mock.cleanup();
    }
  });

  shellTest('switches traffic only after candidate health and exact SHA verification', () => {
    const mock = createCommandMocks();
    try {
      const result = runScript('deploy-blue-green.sh', mock.env);
      expect(result.status).toBe(0);
      const calls = readFileSync(mock.log, 'utf8').trim().split('\n');
      const deployCall = calls.findIndex(
        (line) =>
          line ===
          'curl POST https://api.render.com/v1/services/srv-task-manager-staging-blue/deploys',
      );
      const candidateHealth = calls.findIndex((line) =>
        line.includes('curl https://task-manager-staging-blue.onrender.com/health'),
      );
      const candidateVersion = calls.findIndex((line) =>
        line.includes('curl https://task-manager-staging-blue.onrender.com/version'),
      );
      const workerSwitch = calls.findIndex((line) => line.includes('npx --yes wrangler@4 deploy'));
      const activeColorWrite = calls.findIndex((line) =>
        line.includes('gh variable set STAGING_ACTIVE_COLOR'),
      );
      expect(deployCall).toBeGreaterThan(-1);
      expect(candidateHealth).toBeGreaterThan(deployCall);
      expect(candidateVersion).toBeGreaterThan(candidateHealth);
      expect(workerSwitch).toBeGreaterThan(candidateVersion);
      expect(activeColorWrite).toBeGreaterThan(workerSwitch);
    } finally {
      mock.cleanup();
    }
  });

  shellTest('aborts without switching traffic when Render rejects the deploy', () => {
    const mock = createCommandMocks({ deployFail: '1' });
    try {
      const result = runScript('deploy-blue-green.sh', mock.env);
      expect(result.status).not.toBe(0);
      const calls = readFileSync(mock.log, 'utf8');
      expect(calls).not.toContain('npx --yes wrangler@4 deploy');
      expect(calls).not.toContain('gh variable set STAGING_ACTIVE_COLOR');
    } finally {
      mock.cleanup();
    }
  });

  shellTest('never writes environment variables of an existing service', () => {
    const mock = createCommandMocks();
    try {
      expect(runScript('deploy-blue-green.sh', mock.env).status).toBe(0);
      expect(readFileSync(mock.log, 'utf8')).not.toContain('env-vars');
    } finally {
      mock.cleanup();
    }
  });

  shellTest('leaves the old slot active when the candidate never becomes healthy', () => {
    const mock = createCommandMocks({ candidateHealth: 'fail' });
    try {
      const result = runScript('deploy-blue-green.sh', mock.env);
      expect(result.status).not.toBe(0);
      const calls = readFileSync(mock.log, 'utf8');
      expect(calls).toContain('curl https://task-manager-staging-green.onrender.com/health');
      expect(calls).not.toContain('npx --yes wrangler@4 deploy');
      expect(calls).not.toContain('gh variable set STAGING_ACTIVE_COLOR');
    } finally {
      mock.cleanup();
    }
  });

  shellTest('leaves the old slot active when the candidate SHA does not match', () => {
    const mock = createCommandMocks({ versionSha: 'wrong-sha' });
    try {
      const result = runScript('deploy-blue-green.sh', mock.env);
      expect(result.status).not.toBe(0);
      const calls = readFileSync(mock.log, 'utf8');
      expect(calls).toContain('curl https://task-manager-staging-blue.onrender.com/version');
      expect(calls).not.toContain('npx --yes wrangler@4 deploy');
      expect(calls).not.toContain('gh variable set STAGING_ACTIVE_COLOR');
    } finally {
      mock.cleanup();
    }
  });

  shellTest('validates the rollback target before switching traffic', () => {
    const mock = createCommandMocks();
    try {
      const result = runScript('rollback.sh', {
        ...mock.env,
        DEPLOY_ENV: 'staging',
      });
      expect(result.status).toBe(0);
      const calls = readFileSync(mock.log, 'utf8').trim().split('\n');
      const targetHealth = calls.findIndex((line) =>
        line.includes('curl https://task-manager-staging-green.onrender.com/health'),
      );
      const targetVersion = calls.findIndex((line) =>
        line.includes('curl https://task-manager-staging-green.onrender.com/version'),
      );
      const workerSwitch = calls.findIndex((line) => line.includes('npx --yes wrangler@4 deploy'));
      expect(targetHealth).toBeGreaterThan(-1);
      expect(targetVersion).toBeGreaterThan(targetHealth);
      expect(workerSwitch).toBeGreaterThan(targetVersion);
      expect(
        calls.some((line) =>
          line.includes('gh variable set STAGING_ACTIVE_COLOR --env staging --body green'),
        ),
      ).toBe(true);
    } finally {
      mock.cleanup();
    }
  });

  shellTest('does not switch traffic when the rollback target is unhealthy', () => {
    const mock = createCommandMocks({ previousHealth: 'fail' });
    try {
      const result = runScript('rollback.sh', mock.env);
      expect(result.status).not.toBe(0);
      const calls = readFileSync(mock.log, 'utf8');
      expect(calls).toContain('curl https://task-manager-staging-green.onrender.com/health');
      expect(calls).not.toContain('npx --yes wrangler@4 deploy');
      expect(calls).not.toContain('gh variable set STAGING_ACTIVE_COLOR');
    } finally {
      mock.cleanup();
    }
  });
});
