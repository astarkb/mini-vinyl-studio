from __future__ import annotations

import os
from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import func, select, text

from .auth import hash_password
from .config import FRONTEND_DIST_DIR, ensure_data_dirs
from .database import Base, SessionLocal, engine
from .models import Project, User
from .routers import admin_router, auth_router, factory_router, library_router, projects_router
from .services.factory_catalog import seed_initial_factory_assets
from .services.library_service import backfill_user_libraries


def _run_sqlite_migrations() -> None:
    """Safely add new columns to existing SQLite tables without losing data."""
    migrations = [
        ("custom_songs", "write_vinyl", "BOOLEAN NOT NULL DEFAULT 1"),
        ("custom_songs", "vinyl_copies", "INTEGER NOT NULL DEFAULT 1"),
        ("custom_songs", "library_song_id", "INTEGER"),
        ("projects", "factory_overrides_json", "TEXT NOT NULL DEFAULT '{}'"),
    ]
    with engine.begin() as conn:
        for table, col, ddl in migrations:
            cols = {row[1] for row in conn.execute(text(f"PRAGMA table_info({table})")).fetchall()}
            if cols and col not in cols:
                conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {col} {ddl}"))


def _bootstrap_db() -> None:
    ensure_data_dirs()
    Base.metadata.create_all(bind=engine)
    _run_sqlite_migrations()
    db = SessionLocal()
    try:
        seed_initial_factory_assets(db)
        backfill_user_libraries(db)

        # Optional Docker/env admin bootstrap
        admin_user = os.environ.get("ADMIN_USERNAME", "").strip()
        admin_email = os.environ.get("ADMIN_EMAIL", "admin@local.vinyl").strip().lower()
        admin_pass = os.environ.get("ADMIN_PASSWORD", "").strip()
        if admin_user and admin_pass:
            total = db.scalar(select(func.count(User.id))) or 0
            if total == 0:
                u = User(
                    username=admin_user,
                    email=admin_email,
                    password_hash=hash_password(admin_pass),
                    role="admin",
                    can_flash_flipper=True,
                )
                db.add(u)
                db.flush()
                db.add(Project(user_id=u.id, name="My Custom Vinyl", chip_size_mb=8))
                db.commit()
    finally:
        db.close()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    _bootstrap_db()
    yield


app = FastAPI(title="Mini Vinyl Studio", version="1.0.0", lifespan=lifespan)

# Allow local Vite dev server during development
cors_origins = os.environ.get("CORS_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173").split(",")
app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in cors_origins if o.strip()],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth_router.router)
app.include_router(factory_router.router)
app.include_router(library_router.router)
app.include_router(projects_router.router)
app.include_router(admin_router.router)


@app.get("/api/health")
def health():
    return {"status": "ok", "app": "Mini Vinyl Studio"}


# Serve built React SPA when deployed in Docker / production
if FRONTEND_DIST_DIR.is_dir():
    dist_root = FRONTEND_DIST_DIR.resolve()
    assets_dir = dist_root / "assets"
    if assets_dir.is_dir():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    @app.get("/{full_path:path}")
    def serve_spa(full_path: str):
        candidate = (dist_root / full_path).resolve()
        if full_path and candidate.is_relative_to(dist_root) and candidate.is_file():
            return FileResponse(candidate)
        return FileResponse(dist_root / "index.html")
