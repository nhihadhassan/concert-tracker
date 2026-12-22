"""Reuse Postgres connections across requests in a warm serverless instance.

Every request used to pay for two new connections. This keeps a few idle ones,
checks each before handing it out, and needs no background threads, so a suspended
instance simply reconnects.
"""

from __future__ import annotations

import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager

import psycopg
from psycopg.pq import TransactionStatus
from psycopg.rows import dict_row

MAX_IDLE = 4
MAX_IDLE_SECONDS = 30

_idle: dict[str, list[tuple[float, psycopg.Connection]]] = {}
_lock = threading.Lock()


def _take(url: str) -> psycopg.Connection | None:
    while True:
        with _lock:
            if not _idle.get(url):
                return None
            returned_at, conn = _idle[url].pop()
        if time.monotonic() - returned_at < MAX_IDLE_SECONDS:
            try:
                conn.execute("select 1")
                return conn
            except psycopg.Error:
                pass
        conn.close()


def _give_back(url: str, conn: psycopg.Connection) -> None:
    if not conn.closed and not conn.broken:
        if conn.info.transaction_status == TransactionStatus.IDLE:
            with _lock:
                kept = _idle.setdefault(url, [])
                if len(kept) < MAX_IDLE:
                    kept.append((time.monotonic(), conn))
                    return
    conn.close()


@contextmanager
def connection(url: str, *, connect_timeout: int = 10) -> Iterator[psycopg.Connection]:
    """An autocommit connection returning dictionaries. Use `.transaction()` for atomicity."""
    # A transaction pooler (Neon's "-pooler" host) cannot keep prepared statements.
    conn = _take(url) or psycopg.connect(
        url,
        row_factory=dict_row,
        autocommit=True,
        connect_timeout=connect_timeout,
        prepare_threshold=None,
    )
    try:
        yield conn
    finally:
        _give_back(url, conn)


def close_all() -> None:
    with _lock:
        idle = [conn for kept in _idle.values() for _, conn in kept]
        _idle.clear()
    for conn in idle:
        conn.close()
