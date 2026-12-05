# CI audit: does the pipeline really fail?

## 1. Local run (same commands as CI)

`node scripts/audit-ci.js` (Node 22, run on the project root; every change is reverted afterwards):

| Violation                                       | Expected | Exit code | Result |
| ----------------------------------------------- | -------- | --------- | ------ |
| Prettier: bad formatting                        | fail     | 1         | OK     |
| ESLint: unused variable                         | fail     | 1         | OK     |
| Build: syntax error                             | fail     | 1         | OK     |
| Tests: broken business rule (33 unit tests red) | fail     | 1         | OK     |
| Conventional commits: bad message               | fail     | 1         | OK     |
| Conventional commits: good message              | pass     | 0         | OK     |

## 2. GitHub run (fill in after pushing)

Create a branch `audit/broken-ci`, apply `scripts/audit-ci.js`-style breakages (see POWERSHELL_GUIDE.md, step 9), open a PR and record:

- PR link: `<paste>`
- Screenshot: red `quality / required`, "Merging is blocked"
- Failed step names: `<Prettier / ESLint / Build / Unit tests / Validate PR title>`
- Then a fixed PR showing green and merge enabled: `<paste>`
- Staging check: `curl https://<worker>.workers.dev/version` returns the merge commit SHA
