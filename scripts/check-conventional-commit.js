import { readFileSync, existsSync } from 'node:fs';
const argument = process.argv.slice(2).join(' ').trim();
const message = existsSync(argument) ? readFileSync(argument, 'utf8').trim() : argument;
const pattern =
  /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([a-z0-9._/-]+\))?!?: .{1,}$/;
if (!pattern.test(message) || message.includes('\n')) {
  process.stderr.write('Invalid Conventional Commit. Expected: type(scope): description\n');
  process.exit(1);
}
process.stdout.write('Conventional Commit message is valid\n');
