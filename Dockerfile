# Stage 1: Build React + Vite frontend
FROM node:22-bookworm-slim AS frontend-builder
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

# Stage 2: Python FastAPI + Tritan Codec + Printables (Cairo) + yt-dlp + ffmpeg + lame
FROM python:3.12-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    DATA_DIR=/data

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    ffmpeg \
    lame \
    libcairo2 \
    libcairo2-dev \
    pkg-config \
    gcc \
    fonts-dejavu-core \
    fonts-liberation \
    && rm -rf /var/lib/apt/lists/*

# Include Node binary so yt-dlp can solve YouTube / YouTube Music JS challenges reliably
COPY --from=frontend-builder /usr/local/bin/node /usr/local/bin/node

WORKDIR /app

COPY backend/requirements.txt ./backend/requirements.txt
RUN pip install --no-cache-dir -r backend/requirements.txt

COPY backend/ ./backend/
COPY --from=frontend-builder /app/frontend/dist ./frontend/dist

# Console helper command: `reset-password [user] [new_password]` (or `reset-password --list`)
RUN printf '#!/bin/sh\ncd /app && exec python -m backend.cli_reset_password "$@"\n' > /usr/local/bin/reset-password \
    && chmod +x /usr/local/bin/reset-password

VOLUME ["/data"]
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=3)" || exit 1

CMD ["uvicorn", "backend.main:app", "--host", "0.0.0.0", "--port", "8000"]
