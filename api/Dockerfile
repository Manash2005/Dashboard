# Founder OS sync worker. Railway runs it on a cron schedule (see railway.json):
# each run syncs every source that is due, waits for them, and exits.
FROM python:3.12-slim
COPY --from=ghcr.io/astral-sh/uv:0.8 /uv /usr/local/bin/uv
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy PYTHONUNBUFFERED=1
WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY app ./app
# No .env in the image: Railway passes SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and the
# connector variables as service variables.
CMD ["/app/.venv/bin/python", "-m", "app.sync.scheduler", "--once"]
