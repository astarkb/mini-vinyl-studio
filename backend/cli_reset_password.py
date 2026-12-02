from __future__ import annotations

import argparse
import getpass
import sys
from sqlalchemy import func

from .auth import hash_password, verify_password
from .config import DATA_DIR, ensure_data_dirs
from .database import Base, SessionLocal, engine
from .models import User


def _list_users(users: list[User]) -> None:
    if not users:
        print(f"No users found in {DATA_DIR / 'studio.db'}.")
        return
    print(f"Users in {DATA_DIR / 'studio.db'}:")
    print(f"  {'ID':<4} {'Username':<20} {'Email':<32} {'Role'}")
    print("  " + "-" * 68)
    for u in users:
        print(f"  {u.id:<4} {u.username:<20} {u.email:<32} {u.role}")


def _find_user(db, identifier: str) -> User | None:
    ident = identifier.strip().lower()
    if ident.isdigit():
        u = db.get(User, int(ident))
        if u is not None:
            return u
    return (
        db.query(User)
        .filter((func.lower(User.username) == ident) | (func.lower(User.email) == ident))
        .first()
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="reset-password",
        description="Reset a Mini Vinyl Studio user's password from the CLI.",
    )
    parser.add_argument("identifier", nargs="?", help="Username, email, or numeric ID")
    parser.add_argument("password", nargs="?", help="New password (minimum 6 characters)")
    parser.add_argument("-l", "--list", action="store_true", help="List all user accounts")
    args = parser.parse_args(argv)

    ensure_data_dirs()
    Base.metadata.create_all(bind=engine)
    db = SessionLocal()
    try:
        users = db.query(User).order_by(User.id.asc()).all()
        if args.list:
            _list_users(users)
            return 0

        if not users:
            print(f"No user accounts found in {DATA_DIR / 'studio.db'}.", file=sys.stderr)
            return 1

        identifier = args.identifier
        if not identifier:
            _list_users(users)
            print()
            try:
                identifier = input("User (username, email, or ID): ").strip()
            except (EOFError, KeyboardInterrupt):
                print("\nCancelled.")
                return 1

        user = _find_user(db, identifier)
        if user is None:
            print(f"Error: user '{identifier}' not found.", file=sys.stderr)
            _list_users(users)
            return 1

        new_password = args.password
        if not new_password:
            try:
                pw1 = getpass.getpass(f"New password for '{user.username}' (min. 6 characters): ")
                pw2 = getpass.getpass("Confirm new password: ")
            except (EOFError, KeyboardInterrupt):
                print("\nCancelled.")
                return 1
            if pw1 != pw2:
                print("Error: passwords do not match.", file=sys.stderr)
                return 1
            new_password = pw1

        if len(new_password) < 6:
            print("Error: password must be at least 6 characters.", file=sys.stderr)
            return 1

        user.password_hash = hash_password(new_password)
        db.commit()
        db.refresh(user)
        if not verify_password(new_password, user.password_hash):
            print("Internal error verifying password hash.", file=sys.stderr)
            return 1

        print(f"✓ Password updated for '{user.username}' ({user.email}, role: {user.role}).")
        return 0
    finally:
        db.close()


if __name__ == "__main__":
    raise SystemExit(main())
