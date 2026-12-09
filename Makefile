# Task Manager: single entry points for verification.
#   make test      - install dependencies if needed, run unit, integration, e2e and prototype tests
#   make mutation  - install Stryker if needed, run mutation testing, write HTML and JSON reports
#   make load      - run repeatable HTTP load tests against a temporary SQLite database
#   make load-target - open-loop test at a fixed request rate (default 20 req/s, 120 s), server in its own process
#   make profile   - run the load test with Node.js CPU and heap profiling enabled
#   make scaling   - repeat the 10/20/40-worker and 20,000-task scaling runs
#   make explain   - PostgreSQL EXPLAIN (ANALYZE, BUFFERS) + pool wait in a disposable Docker container
#   make lighthouse - Lighthouse (mobile) against the static prototype UI
#   make perf-verify - recompute every documented performance figure from the raw reports
#   (the same entry points exist as `npm run perf:load|target|profile|scaling|explain|verify` for Windows without make)
#
# No manual server or database setup is needed: integration tests use an in-memory SQLite
# database, file-based tests create and delete their own temporary database, and the e2e
# test starts and stops its own server process.

.PHONY: mutation-lite test unit integration e2e prototype mutation stryker-deps deps lint format-check build smoke verify load load-target profile scaling explain lighthouse perf-verify clean

NPM := npm
STRYKER_VERSION := 9.2.0
STRYKER_PACKAGES := @stryker-mutator/core@$(STRYKER_VERSION)
LOAD_CONCURRENCY ?= 20
LOAD_DURATION ?= 5
LOAD_DATASET ?= 5000
LOAD_REPETITIONS ?= 3
LOAD_RATE ?= 20
LOAD_RATE_DURATION ?= 120
LOAD_RATE_REPETITIONS ?= 1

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
	@if [ ! -x node_modules/.bin/stryker ]; then \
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

# Reproducible HTTP load test. All runs use an isolated temporary SQLite database.
load: deps
	node scripts/performance/load-test.js --label=load --concurrency=$(LOAD_CONCURRENCY) --duration=$(LOAD_DURATION) --dataset=$(LOAD_DATASET) --repetitions=$(LOAD_REPETITIONS)

# Open-loop test: requests are issued at a fixed rate (LOAD_RATE per second) against a server
# started as a separate process on a temporary SQLite database. Latency is measured from the
# moment each request was due. Example: make load-target LOAD_RATE=10 LOAD_RATE_DURATION=60
load-target: deps
	node scripts/performance/load-test.js --label=target --rate=$(LOAD_RATE) --duration=$(LOAD_RATE_DURATION) --dataset=$(LOAD_DATASET) --repetitions=$(LOAD_RATE_REPETITIONS)

# CPU and heap profiles are written under reports/performance/.
profile: deps
	mkdir -p reports/performance
	node --cpu-prof --heap-prof --cpu-prof-dir=reports/performance --heap-prof-dir=reports/performance scripts/performance/load-test.js --label=profile --concurrency=$(LOAD_CONCURRENCY) --duration=$(LOAD_DURATION) --dataset=$(LOAD_DATASET) --repetitions=1

scaling: deps
	$(NPM) run perf:scaling

# Needs Docker. Starts and removes a disposable postgres:16-alpine container.
explain: deps
	$(NPM) run perf:explain

# Needs Chrome/Chromium; fetches Lighthouse on demand with npx.
lighthouse: deps
	$(NPM) run perf:lighthouse

perf-verify: deps
	$(NPM) run perf:verify

clean:
	rm -rf .stryker-tmp coverage
	find . -type f \( -name '*.sqlite' -o -name '*.sqlite-shm' -o -name '*.sqlite-wal' -o -name '*.test.db' \) -not -path './node_modules/*' -delete
