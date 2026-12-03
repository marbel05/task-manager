# Етап 2 — підсумковий звіт

## Головне: що НЕ вдалося виконати

Мережа в середовищі вимкнена (`curl` → код 6, `getaddrinfo ENOTFOUND registry.npmjs.org`).
Тому **не виконано жодної з наступних команд**: `npm ci`, `make test`, `make mutation`,
`npm run lint`, `npm run format:check`, `npm run build`, `npm run test:smoke`, а також unit/integration/e2e/prototype
у справжньому Jest. **Stryker не запускався, HTML/JSON-звіти Stryker не створені, Mutation Score, Killed/Survived/
Timeout/Error/NoCoverage і Jest-покриття (Statements/Branches/Functions/Lines) не отримані.**
У `DEFENSE.md` ці клітинки позначено `pending`, нічого не вигадано. Архів **не є «завершеним і перевіреним»**.

## Що фактично виконано і підтверджено

Тільки те, що можна було виконати без залежностей: Node 22.23.5 + `node:test` + тимчасовий шим `@jest/globals`
(`verification-tools/`). Це **не** справжній Jest.

| Перевірка                                                                                                                  | Результат                                                                         |
| -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `DEFENSE.md`: оригінальний текст збережений як префікс, SHA оригіналу `4286969d…d54d959`                                   | підтверджено                                                                      |
| Unit-тести, що не потребують SQLite (шим): validation, service, controller, retries, policy, fingerprint, logger, shutdown | усі проходять (див. нижче)                                                        |
| `bootstrap`, `database`, `task.repository` (потребують better-sqlite3)                                                     | **не виконувались**                                                               |
| Integration, E2E, prototype                                                                                                | **не виконувались** (потрібні express/supertest/better-sqlite3); файли не змінені |
| Makefile                                                                                                                   | перевірено лише `make -n test` і `make -n mutation` (сухий прогін команд)         |

Підрахунок шимом: validation 47+132, service 12+17, controller 27, repository retries 3 + policy 40, fingerprint 6, logger 15, shutdown 5 — усі проходять.

## Зміни етапу 2

**Нові файли**

- `tests/unit/task.controller.test.js` — контракт HTTP-статусів і заголовка `Idempotency-Key` (межі 128/129, порожній, пробіл, tab, DEL, `\n`, не-ASCII).
- `tests/unit/idempotency-fingerprint.test.js` — golden JSON і SHA-256 відбитка запиту, незалежність від порядку властивостей/пробілів.
- `STAGE2_REPORT.md`.

**Змінені файли**

- `Makefile` — `make test` сам виконує `npm ci` за потреби й запускає unit → integration → e2e → prototype; `make mutation` сам доставляє Stryker 9.2.0 (`--no-save`), запускає його й перевіряє наявність обох звітів; додано `lint`, `format-check`, `build`, `smoke`, `verify`.
- `package.json` — `test:mutation` тепер `stryker run` (раніше `npx --yes --package=…`, що запускалось поза lock-файлом і проєктним `jest`).
- `DEFENSE.md` — додано розділ 10 (рівні тестів, покриття `pending`, Stryker `pending`, аудит топ-3, обмеження, команди); розділи 1–9 не змінені.
- `STAGE1_REPORT.md` — додано посилання на цей звіт.

**Не змінено (навмисно):** `package-lock.json`, усі integration/E2E/prototype тести, код у `src/`, контракти API.
Stryker не додано до `devDependencies`: без реєстру lock-файл не синхронізувати, а розсинхрон зламав би `npm ci` (і CI).

## Топ-3 ситуації «тести зелені, дефект є» (перевірено ін'єкцією дефекту, не Stryker)

Метод: до копії проєкту застосовано один дефект, запущено unit-тести **до** аудиту й **після** (лише ті, що виконуються без SQLite).

| #   | Ін'єктований дефект                                                                         | До аудиту                                                                | Після       |
| --- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ----------- |
| 1   | create без ключа став повторюваним при `SQLITE_BUSY` (ризик дубліката)                      | проходили                                                                | **падають** |
| 2a  | ліміт `Idempotency-Key` 128 → 129                                                           | проходили                                                                | **падають** |
| 2b  | `Idempotency-Key` приймає пробіл                                                            | проходили (в інтеграційних є `has spaces`, але вони не виконувались тут) | **падають** |
| 2c  | довжина ключа необмежена                                                                    | проходили                                                                | **падають** |
| 3   | `validateCreateTask` повертає ключі в іншому порядку → змінюється збережений `request_hash` | проходили                                                                | **падають** |

Пояснення №3: обидва запити всередині одного тесту хешуються одним і тим самим кодом, тож тести узгоджені самі з собою; а на проді записи старої версії стали б хибними 409 після оновлення.
Скрипт: `verification-tools/audit-demo.mjs`.

## Чого я НЕ перевіряв і що може зламатись

- Нові тести писались у шимі; у справжньому Jest 30 можливі розбіжності (наприклад, `jest.fn()` + `mockReturnValue` між тестами, `toBeInstanceOf`, `test.each` з масивами).
- `prettier --check .` майже напевно скаржитиметься на нові файли (є рядки > 100 символів; Prettier тут недоступний). Запустіть `npm run format`.
- ESLint на нових файлах не запускався.
- Сумісність Stryker 9.2.0 з Jest 30 і з `--experimental-vm-modules` **не підтверджена** (вебпошук не дав надійного підтвердження). Якщо `stryker run` не стартує, див. логи `reports/`/`stryker.log` і пробуйте новішу мінорну версію.
- `reports/mutation/` у `.gitignore`; звіти не потраплять у git, якщо їх не додати примусово.

## Як застосувати до локального проєкту

```bash
cd task-manager && git status                        # має бути чисто
unzip -o ../task-manager-stage2-unverified.zip -d /tmp/s2
rsync -a --exclude node_modules --exclude .git /tmp/s2/ ./
git diff --stat
npm ci
npm run format && npm run lint
make test                                            # перший справжній прогін
make mutation                                        # Stryker; звіти в reports/mutation/
npm install -D @stryker-mutator/core@9.2.0 @stryker-mutator/jest-runner@9.2.0   # зробити залежності постійними
```

Після цього заповніть клітинки `pending` у розділі 10 `DEFENSE.md` фактичними числами з виводу Jest і `reports/mutation/mutation.json`
та додайте аналіз кожного вижилого мутанта (категорії: реальна прогалина / еквівалентний / прийнятний).
