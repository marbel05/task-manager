import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const jestEntry = path.join(root, 'node_modules', 'jest', 'bin', 'jest.js');
const compatibility = path.join(root, 'scripts', 'jest-resolve-compat.cjs');
const resolver = path.join(root, 'scripts', 'jest-resolver.cjs');
const result = spawnSync(
  process.execPath,
  [
    '-r',
    compatibility,
    '--experimental-vm-modules',
    jestEntry,
    '--runInBand',
    `--resolver=${resolver}`,
    ...process.argv.slice(2),
  ],
  { cwd: root, stdio: 'inherit' },
);

process.exitCode = result.status ?? 1;
