# Task Manager: single entry points for verification.
#   make test      - install dependencies if needed, run unit, integration, e2e and prototype tests
#   make mutation  - install Stryker if needed, run mutation testing, write HTML and JSON reports
#
# No manual server or database setup is needed: integration tests use an in-memory SQLite
# database, file-based tests create and delete their own temporary database, and the e2e
# test starts and stops its own server process.

.PHONY: mutation-lite test unit integration e2e prototype mutation stryker-deps deps lint format-check build smoke verify clean

NPM := npm
STRYKER_VERSION := 9.2.0
STRYKER_PACKAGES := @stryker-mutator/core@$(STRYKER_VERSION) @stryker-mutator/jest-runner@$(STRYKER_VERSION)

# Re-run `npm ci` only when the manifest or the lock file changed (or node_modules is missing).
node_modules/.package-lock.json: package.json package-lock.json
	$(NPM) ci

deps: node_modules/.package-lock.json

unit: deps
	$(NPM) run test:unit

integration: deps
	$(NPM) run test:integration

e2e: deps
	$(NPM) run test:e2e

prototype: deps
	$(NPM) run test:prototype

test: deps
	@set -e; \
	  $(NPM) run test:unit; \
	  $(NPM) run test:integration; \
	  $(NPM) run test:e2e; \
	  $(NPM) run test:prototype

# Stryker is installed without touching package.json/package-lock.json when it is missing.
# To make it a permanent devDependency run:
#   npm install -D $(STRYKER_PACKAGES)
stryker-deps: deps
	@if [ ! -x node_modules/.bin/stryker ] || [ ! -d node_modules/@stryker-mutator/jest-runner ]; then \
	  echo "Installing Stryker $(STRYKER_VERSION) (not saved to package.json)"; \
	  $(NPM) install --no-save $(STRYKER_PACKAGES); \
	fi

# Offline fallback: no Stryker needed, only the project's own dev dependencies (acorn, jest).
mutation-lite: deps
	$(NPM) run test:mutation:lite

mutation: stryker-deps
	rm -rf reports/mutation .stryker-tmp
	$(NPM) run test:mutation
	@test -s reports/mutation/mutation.html && test -s reports/mutation/mutation.json \
	  || { echo "Stryker did not produce the HTML/JSON reports" >&2; exit 1; }
	@echo "Reports: reports/mutation/mutation.html and reports/mutation/mutation.json"

lint: deps
	$(NPM) run lint

format-check: deps
	$(NPM) run format:check

build: deps
	$(NPM) run build

smoke: deps
	$(NPM) run test:smoke

verify: format-check lint build smoke test

clean:
	rm -rf .stryker-tmp coverage
	find . -type f \( -name '*.sqlite' -o -name '*.sqlite-shm' -o -name '*.sqlite-wal' -o -name '*.test.db' \) -not -path './node_modules/*' -delete
