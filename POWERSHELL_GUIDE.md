# Інструкція (Windows PowerShell): застосувати, перевірити, відправити на GitHub

Замініть `OWNER/REPO` на `marbel05/task-manager`. Потрібні: Node 24, Git, GitHub CLI (`gh`). Fly.io більше не потрібен: хостинг на Render (картка не потрібна).
Репозиторій має бути **публічним** (на безкоштовному плані захист гілок і GHCR-пакет для Render працюють саме так).

## 1. Застосувати зіп до проєкту

```powershell
cd C:\шлях\до\task-manager          # корінь проєкту, де лежить .git
git status                           # запам'ятайте, що було змінено вами
# Розпакувати ПОВЕРХ (node_modules і .git не чіпаються — їх немає в зіпі)
Expand-Archive -Path "$HOME\Downloads\task-manager-ci-cd-final.zip" -DestinationPath . -Force
# Прибрати сміттєві файли, створені помилками PowerShell
Get-ChildItem -Force | Where-Object { $_.Name -like 't #Uf022*' -or $_.Name -eq '--version' } | Remove-Item -Recurse -Force
```

## 2. Локальна перевірка (те саме, що CI)

```powershell
npm ci
npm run format:check
npm run lint
npm run build
npm run test:unit
npm run test:integration
npm run test:e2e
npm run test:smoke
npm run test:prototype
npm run audit:ci          # навмисно ламає код і доводить, що кожна перевірка падає
git status                # після audit:ci змін у src/ бути не повинно
```

Якщо `format:check` скаржиться: `npm run format`, потім повторіть.
Постгрес-тести (`npm run test:postgres`) потребують `DATABASE_URL` локального Postgres; у CI вони йдуть автоматично.

## 3. Гілка, коміти (Conventional Commits), push

```powershell
git switch -c feat/ci-cd-staging
git add -A
git commit -m "ci: add blocking quality gate and blue-green CD"
git push -u origin feat/ci-cd-staging
gh pr create --base main --title "ci: add blocking CI and staging CD" --body "CI, CD, migrations lifecycle, /version, audit"
gh pr checks --watch
```

Назва PR і КОЖЕН коміт мають бути у форматі `type(scope): опис`, інакше CI червоний.

## 4. Налаштування репозиторію (один раз; без цього мердж НЕ заблоковано)

```powershell
$repo = "OWNER/REPO"
# лише squash/rebase (merge-коміти ламають перевірку повідомлень)
gh api -X PATCH "repos/$repo" -F allow_merge_commit=false -F allow_squash_merge=true -F allow_rebase_merge=true | Out-Null
```

Захист `main` (після того, як перший прогін CI вже відбувся і існує перевірка `quality / required`):

```powershell
$json = @'
{
  "required_status_checks": { "strict": true, "contexts": ["quality / required"] },
  "enforce_admins": true,
  "required_pull_request_reviews": { "required_approving_review_count": 0 },
  "restrictions": null,
  "allow_force_pushes": false,
  "allow_deletions": false
}
'@
$json | gh api -X PUT "repos/$repo/branches/main/protection" --input -
```

Перевірка: `gh api repos/$repo/branches/main/protection --jq .required_status_checks.contexts`

## 5. Середовища й секрети

```powershell
gh api -X PUT "repos/$repo/environments/staging" | Out-Null
gh api -X PUT "repos/$repo/environments/production" | Out-Null

# staging (значення вставляєте самі; кожен секрет питається інтерактивно)
foreach ($s in "RENDER_API_KEY","RENDER_OWNER_ID","DATABASE_URL","CLOUDFLARE_API_TOKEN","CLOUDFLARE_ACCOUNT_ID","ORIGIN_AUTH_TOKEN","VARIABLES_TOKEN") {
  gh secret set $s --env staging --repo $repo
}
```

- `ORIGIN_AUTH_TOKEN`: довгий випадковий рядок: `[Convert]::ToBase64String((1..48 | % {Get-Random -Max 256}) -as [byte[]])`.
- `VARIABLES_TOKEN`: fine-grained PAT лише на цей репозиторій, право **Variables: Read and write** (`GITHUB_TOKEN` не може писати змінні середовища).
- `DATABASE_URL`: окрема керована Postgres-БД для staging (TLS). Для production потрібна **інша** БД і ті самі секрети в `production` (+ required reviewers).
- Змінну `STAGING_ACTIVE_COLOR` НЕ створюйте: перший деплой сам підніме `blue` і запише її.
- Cloudflare: у дашборді один раз відкрийте Workers & Pages, щоб з'явився `workers.dev`-піддомен акаунта.

## 6. Перший деплой на staging

```powershell
gh pr merge --squash --delete-branch      # можливий лише при зеленому CI
gh run list --workflow CD --limit 3
gh run watch
```

Після першого успішного CD: GitHub → Packages → `task-manager` → Package settings → **Public** (щоб Render міг тягнути образ).
Якщо деплой впав на pull образу: зробіть пакет публічним і перезапустіть CD: `gh run rerun <id>`.

## 7. Перевірка staging і /version

```powershell
$url = "https://task-manager-staging-router.<ваш-піддомен>.workers.dev"
Invoke-RestMethod "$url/health"
Invoke-RestMethod "$url/version"
git rev-parse HEAD                         # має збігатися з sha із /version (після git pull на main)
Invoke-RestMethod "$url/api/tasks"           # має повернути список через Worker
```

Впишіть цей URL у `README.md` і `AUDIT_CI.md`.

## 8. Індекси / дані / seed (окремі кроки, лише з вашого комп'ютера, не з GitHub Actions)

```powershell
$env:DATABASE_URL = "<пряме підключення Neon>"
npm run migrate:data
npm run db:indexes
$env:SEED_DEMO_DATA = "true"; npm run seed
Remove-Item Env:DATABASE_URL
```

## 9. Аудит на GitHub: червоний PR (докази для захисту)

```powershell
git switch main; git pull
git switch -c audit/broken-ci
Add-Content src\app.js "`nvar   unused = 1"                 # ламає Prettier і ESLint
Set-Content src\broken.js "const = ;"                       # ламає build
git add -A
git commit -m "added broken stuff"                          # поганий формат коміту
git push -u origin audit/broken-ci
gh pr create --base main --title "bad title" --body "audit: CI must fail"
gh pr checks --watch                                        # quality / required = fail
gh pr merge --squash                                        # має бути відмова: merge blocked
```

Зробіть скриншот (червоний check + «Merging is blocked») і вставте в `AUDIT_CI.md`. Потім закрийте PR: `gh pr close --delete-branch`, і покажіть зелений PR з виправленнями.

## 10. Що здавати

`spec.md`, `.github/workflows/*`, `DEFENSE.md`, `standards/adr/0007–0009`, `AUDIT_CI.md` (з посиланнями/скриншотами), публічний URL staging, `/version`.
