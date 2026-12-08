import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
async function collect(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collect(target)));
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      files.push(target);
    }
  }
  return files;
}
const files = [
  ...(await collect('src')),
  ...(await collect('packages/task-repository')),
  ...(await collect('scripts')),
  ...(await collect('deploy/cloudflare')),
];
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { stdio: 'inherit' });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}
process.stdout.write(`Syntax check passed for ${files.length} JavaScript files\n`);
