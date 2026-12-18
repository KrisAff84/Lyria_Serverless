.DEFAULT_GOAL := help
.PHONY: help install dev dev-aws lint format test test-python test-js build clean run-pre-commit release-dry-run

help: ## Show available commands
	@grep -hE '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk -F ':.*## ' '{printf "%-18s %s\n", $$1, $$2}'

install: ## Install dependencies and git hooks
	uv sync --locked
	npm ci
	uv run pre-commit install --hook-type pre-commit --hook-type commit-msg

dev: ## Run the site locally with a fake backend
	node dev/server.js

dev-aws: ## Run the site locally, with the admin page signed in to dev's real backend
	ADMIN_BACKEND=aws node dev/server.js

lint: ## Check formatting and lint Python and JS
	uv run black --check .
	uv run ruff check .
	npm run lint

format: ## Format and auto-fix Python and JS
	uv run ruff check --fix .
	uv run black .
	npm run format

test: test-python test-js ## Run all tests

test-python: ## Run the Lambda tests
	uv run pytest

test-js: ## Run the static site JS tests
	npm test

build: ## Package the Lambdas into src/*.zip (Terraform builds its own on deploy)
	rm -f src/*.zip
	cd src && zip -X lambda.zip lambda_function.py && zip -X player.zip player.py \
		&& zip -X admin.zip admin.py && zip -X signup_check.zip signup_check.py \
		&& zip -X activity.zip activity.py

clean: ## Remove build output and caches
	rm -rf src/*.zip .pytest_cache .ruff_cache

run-pre-commit: ## Run every pre-commit hook on all files
	@echo "Running pre-commit hooks..."
	@uv run pre-commit run --all-files

release-dry-run: ## Preview the next release from main (needs GITHUB_TOKEN)
	npm run release -- --dry-run --no-ci
