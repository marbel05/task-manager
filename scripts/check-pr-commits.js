import { readFileSync } from 'node:fs';

const pattern =
  /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([a-z0-9._/-]+\))?!?: .{1,}$/;
const pages = JSON.parse(readFileSync(0, 'utf8'));
const commits = pages.flat();
const invalid = commits
  .map((item) => item.commit.message.split('\n')[0])
  .filter((message) => !pattern.test(message));
if (invalid.length) {
  process.stderr.write(
    `Invalid Conventional Commit messages:\n${invalid.map((m) => `- ${m}`).join('\n')}\n`,
  );
  process.exit(1);
}
process.stdout.write(`Validated ${commits.length} pull-request commit messages\n`);
