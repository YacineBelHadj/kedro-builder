"""Store immutable versions of shared pipeline edits in a local SQLite database."""

from contextlib import closing
import json
from pathlib import Path
import sqlite3


def database(path):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path, timeout=10)
    conn.row_factory = sqlite3.Row
    return closing(conn)


def initialize(path):
    with database(path) as conn, conn:
        conn.execute("""CREATE TABLE IF NOT EXISTS variants (
            id TEXT PRIMARY KEY, task TEXT NOT NULL, stage TEXT NOT NULL, name TEXT NOT NULL,
            version INTEGER NOT NULL, body TEXT NOT NULL, UNIQUE(task, stage, name, version))""")


def unpack(row):
    return dict(json.loads(row["body"]), id=row["id"], version=row["version"])


def list_variants(path):
    with database(path) as conn:
        return [unpack(row) for row in conn.execute("SELECT * FROM variants ORDER BY rowid DESC")]


def get_variant(path, variant_id):
    with database(path) as conn:
        row = conn.execute("SELECT * FROM variants WHERE id=?", (str(variant_id),)).fetchone()
        return unpack(row) if row else None


def save_variant(path, variant_id, value):
    body = json.dumps(value, sort_keys=True)
    with database(path) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute("SELECT * FROM variants WHERE id=?", (variant_id,)).fetchone()
        if row:
            if row["body"] != body:
                raise ValueError("This save identifier already belongs to another edit.")
            return unpack(row)
        keys = (value["task"], value["stage"], value["name"])
        version = conn.execute("""SELECT COALESCE(MAX(version), 0) + 1 FROM variants
            WHERE task=? AND stage=? AND name=?""", keys).fetchone()[0]
        conn.execute("INSERT INTO variants VALUES (?,?,?,?,?,?)", (variant_id, *keys, version, body))
        return dict(value, id=variant_id, version=version)
