from __future__ import annotations

from datetime import datetime, timezone
from sqlalchemy import Boolean, DateTime, Float, ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .database import Base


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    username: Mapped[str] = mapped_column(String(64), unique=True, index=True, nullable=False)
    email: Mapped[str] = mapped_column(String(160), unique=True, index=True, nullable=False)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    role: Mapped[str] = mapped_column(String(16), default="user", nullable=False)  # "user" | "admin"
    can_flash_flipper: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, nullable=False)

    projects: Mapped[list[Project]] = relationship("Project", back_populates="user", cascade="all, delete-orphan")
    library_songs: Mapped[list[UserLibrarySong]] = relationship(
        "UserLibrarySong",
        back_populates="user",
        cascade="all, delete-orphan",
        order_by="UserLibrarySong.updated_at.desc()",
    )


class UserLibrarySong(Base):
    __tablename__ = "user_library_songs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    user_id: Mapped[int] = mapped_column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    artist: Mapped[str] = mapped_column(String(160), default="Unknown Artist", nullable=False)
    title: Mapped[str] = mapped_column(String(200), default="Untitled", nullable=False)
    album: Mapped[str] = mapped_column(String(160), default="", nullable=False)
    source_type: Mapped[str] = mapped_column(String(16), default="upload", nullable=False)  # upload | youtube
    source_url: Mapped[str | None] = mapped_column(String(512), nullable=True)
    source_path: Mapped[str] = mapped_column(String(512), nullable=False)
    source_duration_s: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    has_saved_trim: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    saved_trim_start_s: Mapped[float | None] = mapped_column(Float, nullable=True)
    saved_trim_end_s: Mapped[float | None] = mapped_column(Float, nullable=True)
    front_cover_path: Mapped[str | None] = mapped_column(String(512), nullable=True)
    back_cover_path: Mapped[str | None] = mapped_column(String(512), nullable=True)
    auto_back: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    label_mode: Mapped[str] = mapped_column(String(24), default="parametric", nullable=False)
    label_preset_slug: Mapped[str | None] = mapped_column(String(64), nullable=True)
    label_config_json: Mapped[str] = mapped_column(Text, default="{}", nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow, nullable=False)

    user: Mapped[User] = relationship("User", back_populates="library_songs")


class FactoryAsset(Base):
    __tablename__ = "factory_assets"

    song_number: Mapped[int] = mapped_column(Integer, primary_key=True)
    front_cover_path: Mapped[str | None] = mapped_column(String(512), nullable=True)
    back_cover_path: Mapped[str | None] = mapped_column(String(512), nullable=True)
    auto_back: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    label_mode: Mapped[str] = mapped_column(String(24), default="parametric", nullable=False)
    label_preset_slug: Mapped[str | None] = mapped_column(String(64), nullable=True)
    label_config_json: Mapped[str] = mapped_column(Text, default="{}", nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow, nullable=False)


class Project(Base):
    __tablename__ = "projects"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    user_id: Mapped[int] = mapped_column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(120), default="My Custom Vinyl", nullable=False)
    chip_size_mb: Mapped[int] = mapped_column(Integer, default=8, nullable=False)  # 8 or 16
    use_uncensored_not_like_us: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    factory_overrides_json: Mapped[str] = mapped_column(Text, default="{}", nullable=False)
    status: Mapped[str] = mapped_column(String(24), default="draft", nullable=False)  # draft | flashed | completed
    notes: Mapped[str] = mapped_column(Text, default="", nullable=False)
    factory_prints_json: Mapped[str] = mapped_column(Text, default="{}", nullable=False)
    avery_start_cell: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    avery_spares: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    last_flashed_build_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow, nullable=False)

    user: Mapped[User] = relationship("User", back_populates="projects")
    custom_songs: Mapped[list[CustomSong]] = relationship(
        "CustomSong", back_populates="project", cascade="all, delete-orphan", order_by="CustomSong.position"
    )
    builds: Mapped[list[Build]] = relationship(
        "Build", back_populates="project", cascade="all, delete-orphan", order_by="Build.created_at.desc()"
    )


class CustomSong(Base):
    __tablename__ = "custom_songs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    project_id: Mapped[int] = mapped_column(Integer, ForeignKey("projects.id"), nullable=False, index=True)
    library_song_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("user_library_songs.id", ondelete="SET NULL"), nullable=True, index=True
    )
    position: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    artist: Mapped[str] = mapped_column(String(160), default="Unknown Artist", nullable=False)
    title: Mapped[str] = mapped_column(String(200), default="Untitled", nullable=False)
    album: Mapped[str] = mapped_column(String(160), default="", nullable=False)
    source_type: Mapped[str] = mapped_column(String(16), default="upload", nullable=False)  # upload | youtube
    source_url: Mapped[str | None] = mapped_column(String(512), nullable=True)
    source_path: Mapped[str] = mapped_column(String(512), nullable=False)
    source_duration_s: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    trim_start_s: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    trim_end_s: Mapped[float] = mapped_column(Float, default=20.0, nullable=False)
    bitrate_kbps: Mapped[int] = mapped_column(Integer, default=36, nullable=False)
    mode_byte: Mapped[int] = mapped_column(Integer, default=0xA9, nullable=False)
    auto_normalize: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    gain_db: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    trd_path: Mapped[str | None] = mapped_column(String(512), nullable=True)
    trd_size_bytes: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    encoded_duration_s: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    preview_mp3_path: Mapped[str | None] = mapped_column(String(512), nullable=True)
    encode_stats_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    encode_dirty: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    front_cover_path: Mapped[str | None] = mapped_column(String(512), nullable=True)
    back_cover_path: Mapped[str | None] = mapped_column(String(512), nullable=True)
    auto_back: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    label_mode: Mapped[str] = mapped_column(String(24), default="parametric", nullable=False)
    label_preset_slug: Mapped[str | None] = mapped_column(String(64), nullable=True)
    label_config_json: Mapped[str] = mapped_column(Text, default="{}", nullable=False)
    write_vinyl: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    vinyl_copies: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    print_checked: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    print_copies: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow, nullable=False)

    project: Mapped[Project] = relationship("Project", back_populates="custom_songs")
    library_song: Mapped[UserLibrarySong | None] = relationship("UserLibrarySong")


class Build(Base):
    __tablename__ = "builds"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    project_id: Mapped[int] = mapped_column(Integer, ForeignKey("projects.id"), nullable=False, index=True)
    chip_size_mb: Mapped[int] = mapped_column(Integer, nullable=False)
    baseline_type: Mapped[str] = mapped_column(String(32), default="factory_8mb", nullable=False)
    baseline_build_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    rom_path: Mapped[str] = mapped_column(String(512), nullable=False)
    patch_path: Mapped[str] = mapped_column(String(512), nullable=False)
    rom_size_bytes: Mapped[int] = mapped_column(Integer, nullable=False)
    used_bytes: Mapped[int] = mapped_column(Integer, nullable=False)
    patch_sectors: Mapped[int] = mapped_column(Integer, nullable=False)
    patch_size_bytes: Mapped[int] = mapped_column(Integer, nullable=False)
    track_count: Mapped[int] = mapped_column(Integer, nullable=False)
    rom_md5: Mapped[str] = mapped_column(String(64), nullable=False)
    patch_md5: Mapped[str] = mapped_column(String(64), nullable=False)
    manifest_json: Mapped[str] = mapped_column(Text, default="{}", nullable=False)
    is_flashed: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, nullable=False)

    project: Mapped[Project] = relationship("Project", back_populates="builds")
