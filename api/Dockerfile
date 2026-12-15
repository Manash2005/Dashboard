# Founder OS sync worker. Railway runs it on a cron schedule (*/5, set in the service settings):
# each run syncs every source that is due, waits for them, and exits.
FROM python:3.12-slim
# Same uv minor version as the one that wrote uv.lock.
COPY --from=ghcr.io/astral-sh/uv:0.12 /uv /usr/local/bin/uv
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never PYTHONUNBUFFERED=1
WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY app ./app
# No .env in the image: Railway passes SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and the
# connector variables as service variables.
CMD ["/app/.venv/bin/python", "-m", "app.sync.scheduler", "--once"]
