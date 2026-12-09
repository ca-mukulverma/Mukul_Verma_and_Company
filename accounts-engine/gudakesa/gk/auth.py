"""Sign-in: staff IDs with passwords (made by the admin) and the admin key (held by MVC).

Passwords and the admin key are never stored: only a salted PBKDF2-SHA256 hash. Everyone signs in, so the Activity
log shows exactly who did what (two people can work in the app on different PCs)."""
from __future__ import annotations

import datetime as dt
import hashlib
import hmac
import os
import re

from .db import DB, SESSION

ITER = 200_000
ADMIN_KEY_SETTING = "_admin_key_hash"


def hash_secret(secret: str) -> str:
    salt = os.urandom(16)
    h = hashlib.pbkdf2_hmac("sha256", secret.encode("utf-8"), salt, ITER)
    return f"pbkdf2${ITER}${salt.hex()}${h.hex()}"


def check_secret(secret: str, stored: str) -> bool:
    try:
        _, it, salt, h = (stored or "").split("$")
        calc = hashlib.pbkdf2_hmac("sha256", (secret or "").encode("utf-8"), bytes.fromhex(salt), int(it))
        return hmac.compare_digest(calc.hex(), h)
    except (ValueError, TypeError):
        return False


def strong_enough(pw: str) -> str | None:
    if len(pw or "") < 6:
        return "at least 6 characters"
    return None


# ------------------------------------------------------------------ admin key
def admin_key_set(db: DB) -> bool:
    return bool(db.settings().get(ADMIN_KEY_SETTING))


def set_admin_key(db: DB, key: str, old_key: str | None = None) -> None:
    if admin_key_set(db) and not check_secret(old_key or "", db.settings()[ADMIN_KEY_SETTING]):
        raise PermissionError("the present admin key is wrong")
    if len(key or "") < 8:
        raise ValueError("the admin key must have at least 8 characters")
    db.set_setting(ADMIN_KEY_SETTING, hash_secret(key))
    db.log("ADMIN", "admin key set / changed")


def sign_in_admin(db: DB, key: str) -> bool:
    if check_secret(key, db.settings().get(ADMIN_KEY_SETTING) or ""):
        SESSION.update({"login": "admin", "name": "ADMIN (MVC)", "role": "admin"})
        db.log("SIGN-IN", "admin signed in with the admin key")
        return True
    db.log("SIGN-IN-FAIL", "wrong admin key")
    return False


# ------------------------------------------------------------------ staff users
def users(db: DB) -> list[dict]:
    return db.q("SELECT id, login, name, role, active, created_by, created_at, last_login FROM users ORDER BY login")


def add_user(db: DB, login: str, name: str, password: str, role: str = "staff") -> int:
    if SESSION.get("role") != "admin":
        raise PermissionError("only the admin can create users")
    login = (login or "").strip().lower()
    if not re.fullmatch(r"[a-z0-9._-]{3,20}", login):
        raise ValueError("user ID: 3-20 letters / digits (no spaces), e.g. 'priya' or 'accounts1'")
    bad = strong_enough(password)
    if bad:
        raise ValueError("password: " + bad)
    if db.one("SELECT id FROM users WHERE login=?", (login,)):
        raise ValueError(f"user ID '{login}' already exists")
    uid = db.insert("users", {"login": login, "name": (name or login).strip(), "pw": hash_secret(password),
                              "role": role if role in ("staff", "reviewer", "admin") else "staff", "active": 1,
                              "created_by": SESSION.get("name"),
                              "created_at": dt.datetime.now().isoformat(timespec="seconds")})
    db.log("USER", f"user '{login}' ({name}) created as {role}")
    return uid


def reset_password(db: DB, uid: int, password: str) -> None:
    if SESSION.get("role") != "admin":
        raise PermissionError("only the admin can reset a password")
    bad = strong_enough(password)
    if bad:
        raise ValueError("password: " + bad)
    u = db.one("SELECT login FROM users WHERE id=?", (uid,))
    db.update("users", uid, {"pw": hash_secret(password)})
    db.log("USER", f"password of '{u['login']}' reset by admin")


def set_active(db: DB, uid: int, active: bool) -> None:
    if SESSION.get("role") != "admin":
        raise PermissionError("only the admin can switch users on / off")
    u = db.one("SELECT login FROM users WHERE id=?", (uid,))
    db.update("users", uid, {"active": 1 if active else 0})
    db.log("USER", f"user '{u['login']}' {'switched on' if active else 'switched off'}")


def change_own_password(db: DB, old: str, new: str) -> None:
    u = db.one("SELECT * FROM users WHERE login=?", (SESSION.get("login"),))
    if not u:
        raise PermissionError("sign in with your user ID first")
    if not check_secret(old, u["pw"]):
        raise PermissionError("the present password is wrong")
    bad = strong_enough(new)
    if bad:
        raise ValueError("new password: " + bad)
    db.update("users", u["id"], {"pw": hash_secret(new)})
    db.log("USER", "changed own password")


def sign_in(db: DB, login: str, password: str) -> bool:
    u = db.one("SELECT * FROM users WHERE login=?", ((login or "").strip().lower(),))
    if not u or not u["active"] or not check_secret(password, u["pw"]):
        db.log("SIGN-IN-FAIL", f"wrong user ID / password for '{login}'")
        return False
    SESSION.update({"login": u["login"], "name": u["name"] or u["login"], "role": u["role"] or "staff"})
    db.update("users", u["id"], {"last_login": dt.datetime.now().isoformat(timespec="seconds")})
    db.log("SIGN-IN", f"{u['login']} signed in")
    return True


def sign_out(db: DB) -> None:
    if SESSION:
        db.log("SIGN-OUT", f"{SESSION.get('login')} signed out")
    SESSION.clear()


# ------------------------------------------------------------------ admin data editor (any table)
EDITABLE_EXCLUDE = {"users": {"pw"}}


def tables(db: DB) -> list[str]:
    return [r["name"] for r in db.q("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' "
                                    "ORDER BY name")]


def table_rows(db: DB, table: str, limit: int = 5000) -> tuple[list[str], list[dict]]:
    if table not in tables(db):
        raise ValueError("unknown table")
    cols = [r["name"] for r in db.q(f"PRAGMA table_info({table})")]
    rows = db.q(f"SELECT rowid AS _rowid, * FROM {table} ORDER BY rowid DESC LIMIT {int(limit)}")
    return cols, rows


def save_cell(db: DB, table: str, rowid: int, col: str, value) -> None:
    """Admin only. Every change is written to the Activity log with the old and the new value."""
    if SESSION.get("role") != "admin":
        raise PermissionError("only the admin can change data directly")
    cols = [r["name"] for r in db.q(f"PRAGMA table_info({table})")]
    if table not in tables(db) or col not in cols or col in EDITABLE_EXCLUDE.get(table, set()):
        raise ValueError("this column cannot be changed here")
    old = db.one(f"SELECT {col} AS v FROM {table} WHERE rowid=?", (rowid,))
    db.x(f"UPDATE {table} SET {col}=? WHERE rowid=?", (value if value != "" else None, rowid))
    db.log("ADMIN-EDIT", f"{table} row {rowid}: {col} '{old['v'] if old else ''}' -> '{value}'")


def delete_row(db: DB, table: str, rowid: int) -> None:
    if SESSION.get("role") != "admin":
        raise PermissionError("only the admin can delete data directly")
    if table not in tables(db):
        raise ValueError("unknown table")
    row = db.one(f"SELECT * FROM {table} WHERE rowid=?", (rowid,))
    db.x(f"DELETE FROM {table} WHERE rowid=?", (rowid,))
    db.log("ADMIN-DELETE", f"{table} row {rowid} deleted: {str(row)[:300]}")
