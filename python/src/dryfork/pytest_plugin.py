"""pytest: a fork of a Bittensor subnet for one test.

    def test_owner_can_switch_consensus(dryfork_fork):
        dryfork_fork.as_("owner", "adminUtils.sudoSetEpochConsensus", 114, "Null")

The fixture starts ``dryfork up``, by default from the snapshot of subnet 114 that comes with dryfork and with
no network, and for the length of the test refuses every other connection this Python process tries to open.
So a bare ``bittensor.Subtensor()``, which would mean mainnet, raises instead of connecting. It is a guard rail,
not a sandbox: see ``dryfork.guard``.

``@pytest.mark.dryfork(netuid=44, live=True)`` reads another subnet's newest state from the public node instead.
The bundled snapshot holds what the fork's first 4 blocks read, and nothing from before the fork: a test
that needs more blocks, or that sends transactions with the SDK, must go live. Offline, the owner calls of
``as_`` and the SDK's ordinary reads work.

The command line tool is the engine. It is found through ``DRYFORK_CLI``, then a source checkout around this
file, then ``dryfork`` on PATH (``npm pack github:edycutjong/dryfork && npm install -g ./dryfork-*.tgz``).
"""

from __future__ import annotations

import json
import os
import shlex
import shutil
import signal
import subprocess
import threading
from collections.abc import Iterator, Sequence
from dataclasses import dataclass, field
from pathlib import Path

import pytest

from .guard import ALLOW, LOOPBACK, STARTUP, scoped

START_TIMEOUT = 300


class ForkError(RuntimeError):
    """dryfork answered with an error. ``code`` is its exit code (9: the chain refused the call)."""

    def __init__(self, message: str, code: int, result: dict | None = None):
        super().__init__(message)
        self.code = code
        self.result = result


def find_cli() -> list[str]:
    """The command that starts the dryfork CLI."""
    named = os.environ.get("DRYFORK_CLI")
    if named:
        return shlex.split(named)
    source = Path(__file__).resolve().parents[3] / "cli" / "src" / "bin.ts"
    node = shutil.which("node")
    if source.is_file() and node:
        return [node, str(source)]
    installed = shutil.which("dryfork")
    if installed:
        return [installed]
    raise ForkError(
        "the dryfork command is not installed: npm pack github:edycutjong/dryfork && npm install -g ./dryfork-*.tgz (Node 22.18 or newer), "
        "or set DRYFORK_CLI",
        2,
    )


@dataclass
class Fork:
    """A running local node, forked from a subnet's real state."""

    url: str
    netuid: int
    port: int
    _cli: Sequence[str] = field(repr=False, default=())
    _env: dict[str, str] = field(repr=False, default_factory=dict)
    wallet_path: str = ""

    def wallet(self):
        """The published test key //Alice as a ``bittensor.Wallet``, from a folder of this test's own.

        Always use this one: ``bittensor.Wallet("alice")`` alone would look in your real wallet folder.
        """
        from bittensor import Wallet

        return Wallet(name="alice", hotkey="default", path=self.wallet_path)

    def as_(self, who: str, call: str, *args: object) -> dict:
        """One call as any key, without a key: ``as_("owner", "adminUtils.sudoSetTempo", 114, 360)``."""
        words = [a if isinstance(a, str) else json.dumps(a) for a in args]
        return self._run("as", who, "--json", "--port", str(self.port), "--", call, *words)

    def delegate(self, role: str) -> dict:
        """Let the published test key //Alice act for ``owner`` (a proxy) or set a validator's weights."""
        return self._run("delegate", role, "--json", "--port", str(self.port))

    def jump(self) -> dict:
        """Build blocks until the subnet's epoch has run, and say which block it ran in."""
        return self._run("jump", "--json", "--port", str(self.port), timeout=3600)

    def what_if(self, *change: str, offline: bool = True) -> dict:
        """The subnet's last epoch with and without one change: ``what_if("--set", "epoch_consensus=null")``.

        This is its own run on its own fork: it does not see what the test did to this node.
        """
        source = ["--offline"] if offline else []
        return self._run("what-if", "--netuid", str(self.netuid), *change, *source, "--json", timeout=900)

    def _run(self, *args: str, timeout: int = 600) -> dict:
        done = subprocess.run(
            [*self._cli, *args], env=self._env, capture_output=True, text=True, timeout=timeout, check=False
        )
        try:
            result = json.loads(done.stdout) if done.stdout.strip() else None
        except json.JSONDecodeError:
            result = None
        # 7 means a loss above --fail-if-loss: the report is there, and judging it is the test's job
        if done.returncode not in (0, 7) or result is None:
            said = done.stderr.strip().splitlines()
            # what went wrong, and after it what to do about it
            tail = said[-2 if said and said[-1].startswith("Next: ") else -1 :]
            raise ForkError("\n".join(tail) or f"dryfork exit {done.returncode}", done.returncode, result)
        return result


def _start(command: list[str], env: dict[str, str], log: Path) -> tuple[subprocess.Popen, str]:
    """Start the node and wait for the line that says where it listens."""
    with log.open("w") as errors:
        child = subprocess.Popen(command, env=env, stdout=subprocess.PIPE, stderr=errors, text=True)
    found: list[str] = []
    ready = threading.Event()

    def read() -> None:
        assert child.stdout is not None
        for line in child.stdout:
            if line.startswith("Local node ready: "):
                found.append(line.split(": ", 1)[1].strip())
                ready.set()
        ready.set()

    threading.Thread(target=read, daemon=True).start()
    ready.wait(START_TIMEOUT)
    if not found:
        _stop(child)
        said = log.read_text().strip().splitlines()[-5:]
        raise ForkError("the local node did not start:\n" + "\n".join(said), child.returncode or 1)
    return child, found[0]


def _stop(child: subprocess.Popen) -> None:
    if child.poll() is None:
        child.send_signal(signal.SIGINT)
        try:
            child.wait(timeout=15)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait()


def pytest_configure(config: pytest.Config) -> None:
    config.addinivalue_line(
        "markers", "dryfork(netuid=114, live=False, at=None): which fork the dryfork_fork fixture starts"
    )


@pytest.fixture
def dryfork_fork(
    request: pytest.FixtureRequest, tmp_path_factory: pytest.TempPathFactory, monkeypatch: pytest.MonkeyPatch
) -> Iterator[Fork]:
    """A fresh local node for this test; the test's own process may connect to nothing else."""
    marker = request.node.get_closest_marker("dryfork")
    options = dict(marker.kwargs) if marker else {}
    netuid = int(options.pop("netuid", 114))
    live = bool(options.pop("live", False))
    at = options.pop("at", None)
    if options:
        raise TypeError(f"the dryfork marker takes netuid, live and at, not {', '.join(options)}")

    own = tmp_path_factory.mktemp("dryfork")
    cli = find_cli()
    env = {k: v for k, v in os.environ.items() if not k.startswith(("BT_", "DRYFORK_"))}
    env["DRYFORK_RUN"] = str(own / "run")
    home = own / "home"
    home.mkdir()
    wallets = str(home / ".bittensor" / "wallets")
    command = [*cli, "up", "--netuid", str(netuid), "--wallet-home", str(home)]
    command += [] if live else ["--offline"]
    command += [] if at is None else ["--at", str(at)]
    child, url = _start(command, env, own / "node.log")
    try:
        port = int(url.rsplit(":", 1)[1])
        # the test and every Python it starts: the fork's address for the SDK, an empty home, no real wallet
        for name in [k for k in os.environ if k.startswith("BT_")]:
            monkeypatch.delenv(name)
        for name, value in {
            "HOME": str(home),
            "USERPROFILE": str(home),
            "BT_NETWORK": url,
            "BT_CHAIN_ENDPOINT": url,
            "BT_FALLBACK_ENDPOINTS": "none",
            "BT_ARCHIVE_ENDPOINTS": "none",
            "BT_WALLET_PATH": wallets,
            ALLOW: f"{LOOPBACK}:{port}",
        }.items():
            monkeypatch.setenv(name, value)
        monkeypatch.setenv(
            "PYTHONPATH", os.pathsep.join(p for p in (str(STARTUP), os.environ.get("PYTHONPATH")) if p)
        )
        with scoped(f"{LOOPBACK}:{port}"):
            yield Fork(url=url, netuid=netuid, port=port, _cli=cli, _env=env, wallet_path=wallets)
    finally:
        _stop(child)
