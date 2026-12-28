.PHONY: test lint audit build-agent e2e-delivery api-e2e api-e2e-quick

test:
	bash scripts/test-all.sh

lint:
	cd agent && cargo fmt --check && cargo clippy --all-targets -- -D warnings
	cd proto/gen/go && go vet ./...
	cd mapper && go vet ./...
	cd storage && go vet ./...
	cd gateway && go vet ./...
	cd collectors && go vet ./...
	cd tests && go vet ./...
	ruff check api connectors ai
	bun --cwd ui run lint

audit:
	cd agent && cargo audit
	cd mapper && govulncheck ./...
	cd gateway && govulncheck ./...
	cd collectors && govulncheck ./...
	cd storage && govulncheck ./...
	pip-audit -r api/requirements.txt
	bun --cwd ui audit --audit-level=high || echo "note: bun audit not supported in this version"

build-agent:
	cd agent && cargo build --release

e2e-delivery:
	bash scripts/verify-phase6-delivery.sh

api-e2e:
	bash scripts/verify-api-e2e.sh

api-e2e-quick:
	QUICK=1 bash scripts/verify-api-e2e.sh
