from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from ..auth import (
    clear_session_cookie,
    get_current_user,
    get_current_user_optional,
    hash_password,
    set_session_cookie,
    verify_password,
)
from ..config import ALLOW_REGISTRATION
from ..database import get_db
from ..models import Project, User

router = APIRouter(prefix="/api/auth", tags=["auth"])


class RegisterBody(BaseModel):
    username: str = Field(..., min_length=2, max_length=64)
    email: str = Field(..., min_length=4, max_length=160)
    password: str = Field(..., min_length=6, max_length=128)
    lang: str = Field("en", max_length=8)


class LoginBody(BaseModel):
    identifier: str = Field(..., min_length=2)  # username or email
    password: str = Field(..., min_length=1)


def _user_dto(u: User) -> dict:
    return {
        "id": u.id,
        "username": u.username,
        "email": u.email,
        "role": u.role,
        "can_flash_flipper": bool(u.role == "admin" or u.can_flash_flipper),
        "created_at": u.created_at.isoformat() if u.created_at else None,
    }


@router.get("/status")
def auth_status(user: User | None = Depends(get_current_user_optional), db: Session = Depends(get_db)):
    total_users = db.scalar(select(func.count(User.id))) or 0
    needs_setup = total_users == 0
    return {
        "needs_setup": needs_setup,
        "allow_registration": bool(needs_setup or ALLOW_REGISTRATION),
        "user": _user_dto(user) if user else None,
    }


@router.post("/register")
def register(body: RegisterBody, response: Response, db: Session = Depends(get_db)):
    total_users = db.scalar(select(func.count(User.id))) or 0
    is_first = total_users == 0
    if not is_first and not ALLOW_REGISTRATION:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="New account registration is disabled")

    username = body.username.strip()
    email = body.email.strip().lower()
    if "@" not in email or "." not in email.split("@", 1)[-1]:
        raise HTTPException(status_code=400, detail="Invalid email address")

    existing = db.scalar(select(User).where(or_(func.lower(User.username) == username.lower(), User.email == email)))
    if existing:
        raise HTTPException(status_code=409, detail="Username or email is already in use")

    user = User(
        username=username,
        email=email,
        password_hash=hash_password(body.password),
        role="admin" if is_first else "user",
        can_flash_flipper=is_first,
    )
    db.add(user)
    db.flush()

    # Create a default starter project for every new account
    starter_name = "Mon Vinyle Perso" if body.lang == "fr" else "My Custom Vinyl"
    default_proj = Project(
        user_id=user.id,
        name=starter_name,
        chip_size_mb=8,
    )
    db.add(default_proj)
    db.commit()
    db.refresh(user)

    set_session_cookie(response, user.id)
    return {"user": _user_dto(user), "first_admin": is_first}


@router.post("/login")
def login(body: LoginBody, response: Response, db: Session = Depends(get_db)):
    ident = body.identifier.strip().lower()
    user = db.scalar(select(User).where(or_(func.lower(User.username) == ident, func.lower(User.email) == ident)))
    if not user or not verify_password(body.password, user.password_hash):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid credentials")
    set_session_cookie(response, user.id)
    return {"user": _user_dto(user)}


@router.post("/logout")
def logout(response: Response):
    clear_session_cookie(response)
    return {"ok": True}


@router.get("/me")
def me(user: User = Depends(get_current_user)):
    return {"user": _user_dto(user)}
