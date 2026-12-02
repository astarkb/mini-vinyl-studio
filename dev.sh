#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if [ ! -x "./backend/.venv/bin/uvicorn" ]; then
  echo "▶ Creating Python virtual environment and installing backend dependencies..."
  python3 -m venv --system-site-packages ./backend/.venv
  ./backend/.venv/bin/pip install --upgrade pip
  ./backend/.venv/bin/pip install -r ./backend/requirements.txt
fi

if [ ! -d "./frontend/node_modules" ]; then
  echo "▶ Installing frontend dependencies..."
  (cd frontend && npm install)
fi

echo "▶ Starting FastAPI backend (http://127.0.0.1:8000)..."
./backend/.venv/bin/uvicorn backend.main:app --host 127.0.0.1 --port 8000 --reload &
BACK_PID=$!

echo "▶ Starting Vite frontend (http://localhost:5173)..."
(cd frontend && npm run dev) &
FRONT_PID=$!

trap 'kill $BACK_PID $FRONT_PID 2>/dev/null || true' EXIT INT TERM
wait
