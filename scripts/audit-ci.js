// Deliberately breaks the code, runs the SAME commands CI runs, and proves each one fails.
// Every mutation is restored afterwards. Usage: node scripts/audit-ci.js
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

const run = (cmd) => spawnSync(cmd, { shell: true, encoding: 'utf8' });
const target = 'src/app.js';
const validation = 'src/validation/task.validation.js';

function withChange(file, change, cmd) {
  const original = readFileSync(file, 'utf8');
  try {
    writeFileSync(file, change(original));
    return run(cmd);
  } finally {
    writeFileSync(file, original);
  }
}

const cases = [
  [
    'Prettier: bad formatting',
    () =>
      withChange(
        target,
        (s) => `${s}\nconst   x  =  1\n`,
        'node node_modules/prettier/bin/prettier.cjs --check .',
      ),
  ],
  [
    'ESLint: unused variable',
    () =>
      withChange(
        target,
        (s) => `${s}\nconst unused = 1;\n`,
        'node node_modules/eslint/bin/eslint.js .',
      ),
  ],
  [
    'Build: syntax error',
    () => {
      writeFileSync('src/broken.js', 'const = ;\n');
      try {
        return run('npm run build');
      } finally {
        rmSync('src/broken.js', { force: true });
      }
    },
  ],
  [
    'Tests: broken business rule',
    () => withChange(validation, (s) => s.replace("'todo'", "'todoX'"), 'npm run test:unit'),
  ],
  [
    'Conventional commits: bad message',
    () => run('node scripts/check-conventional-commit.js "added stuff"'),
  ],
  [
    'Conventional commits: good message (must PASS)',
    () => run('node scripts/check-conventional-commit.js "feat: add x"'),
    true,
  ],
];

let failures = 0;
process.stdout.write('| Violation | Expected | Exit code | Result |\n| --- | --- | --- | --- |\n');
for (const [name, fn, mustPass] of cases) {
  const { status } = fn();
  const ok = mustPass ? status === 0 : status !== 0;
  if (!ok) {
    failures += 1;
  }
  process.stdout.write(
    `| ${name} | ${mustPass ? 'pass' : 'fail'} | ${status} | ${ok ? 'OK' : 'AUDIT FAILED'} |\n`,
  );
}
for (const f of ['src/broken.js']) {
  if (existsSync(f)) {
    rmSync(f);
  }
}
process.exit(failures ? 1 : 0);
