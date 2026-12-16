run-pre-commit:
	@echo "Running pre-commit hooks..."
	@uv run pre-commit run --all-files
