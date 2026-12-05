import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

if (!existsSync('node_modules/husky/bin.js')) {
  process.stdout.write('Husky is not installed (production install); skipping Git hooks\n');
} else {
  const result = spawnSync(process.execPath, ['node_modules/husky/bin.js'], { stdio: 'inherit' });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}
