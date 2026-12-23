"""A guard rail, not a sandbox: it stops Python's own sockets from reaching anywhere but the program's fork.

It covers a Python process that loads Python's start-up files, and its Python children. It does not cover
``python -S``, ``-I`` or ``-E``, a child started with an empty environment, or a library that opens
connections in C or Rust.

The Bittensor SDK ignores the BT_* network variables outside its command line, so a script that says
``Subtensor()`` would talk to mainnet. This hook refuses that connection before it opens.
"""

from __future__ import annotations

import os
import sys
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path

STARTUP = Path(__file__).parent / "startup"
ALLOW = "DRYFORK_ALLOW"
REPORT = "DRYFORK_REPORT"
LOOPBACK = "127.0.0.1"


class Refused(PermissionError):
    """The program tried to reach something other than its fork."""


def _report(line: str) -> None:
    path = os.environ.get(REPORT)
    if not path:
        return
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
    try:
        os.write(fd, (line + "\n").encode())
    finally:
        os.close(fd)


def _refuse(what: str, allowed: str) -> None:
    _report(f"refused {what}")
    raise Refused(f"dryfork refused {what}: this program may only reach its fork at {allowed}")


def _check(allowed: str) -> str:
    host, _, port = allowed.rpartition(":")
    if host != LOOPBACK or not port.isdigit():
        raise ValueError(f"{ALLOW} must be {LOOPBACK}:<port>, not {allowed!r}")
    return allowed


def _hook(current: Callable[[], str | None]) -> Callable[[str, tuple], None]:
    """An audit hook that refuses whatever is not ``current()``; with ``None`` it lets everything through."""

    def hook(event: str, args: tuple) -> None:
        if not event.startswith("socket."):
            return
        allowed = current()
        if allowed is None:
            return
        if event in ("socket.connect", "socket.sendto", "socket.sendmsg"):
            address = args[1]
            if isinstance(address, tuple) and f"{address[0]}:{address[1]}" != allowed:
                _refuse(f"a connection to {address[0]}:{address[1]}", allowed)
        elif event in ("socket.getaddrinfo", "socket.gethostbyname", "socket.gethostbyaddr"):
            name = args[0].decode() if isinstance(args[0], bytes) else args[0]
            if name not in (LOOPBACK, "", None):
                _refuse(f"a lookup of {name}", allowed)

    return hook


def install(allowed: str) -> None:
    """Refuse every connection and name lookup except to ``allowed`` ("127.0.0.1:<port>"). Cannot be undone."""
    _check(allowed)
    sys.addaudithook(_hook(lambda: allowed))
    _report("loaded")


# Python never removes an audit hook, so the scoped form installs one for the life of the process and switches
# it on and off. The switch is one value for the whole process: threads of a library are covered too.
_scope: list[str] = []
_scope_hooked = False


@contextmanager
def scoped(allowed: str) -> Iterator[None]:
    """The same refusal, for as long as the ``with`` block runs."""
    global _scope_hooked
    _check(allowed)
    if not _scope_hooked:
        sys.addaudithook(_hook(lambda: _scope[-1] if _scope else None))
        _scope_hooked = True
    _scope.append(allowed)
    try:
        yield
    finally:
        _scope.pop()


def guarded_env(port: int, report: str | None = None, base: dict[str, str] | None = None) -> dict[str, str]:
    """Environment for a child process that starts with the hook in place."""
    env = dict(os.environ if base is None else base)
    env[ALLOW] = f"{LOOPBACK}:{port}"
    env["PYTHONPATH"] = os.pathsep.join(p for p in (str(STARTUP), env.get("PYTHONPATH")) if p)
    env.pop(REPORT, None)
    if report:
        env[REPORT] = report
    return env
