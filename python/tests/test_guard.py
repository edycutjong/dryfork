import shutil
import socket
import subprocess
import sys

import pytest

from dryfork import guarded_env
from dryfork.guard import STARTUP


@pytest.fixture
def fork():
    """Stands in for the fork: something that listens on 127.0.0.1."""
    with socket.create_server(("127.0.0.1", 0)) as server:
        yield server.getsockname()[1]


def run(code, port, tmp_path, *flags, **extra):
    report = tmp_path / "report.txt"
    env = {**guarded_env(port, str(report)), **extra}
    done = subprocess.run(
        [sys.executable, *flags, "-c", code], env=env, capture_output=True, text=True, timeout=30, check=False
    )
    return done, report.read_text().splitlines() if report.exists() else []


def test_the_fork_can_be_reached(fork, tmp_path):
    code = f"import socket; socket.create_connection(('127.0.0.1', {fork})).close(); print('ok')"
    done, report = run(code, fork, tmp_path)
    assert done.stdout.strip() == "ok", done.stderr
    assert report == ["loaded"]


@pytest.mark.parametrize(
    "target",
    [
        "('entrypoint-finney.opentensor.ai', 443)",
        "('archive.chain.opentensor.ai', 443)",
        "('192.0.2.1', 443)",
        "('localhost', 9944)",
    ],
)
def test_everything_else_is_refused(target, fork, tmp_path):
    done, report = run(f"import socket; socket.create_connection({target}, 5)", fork, tmp_path)
    assert done.returncode != 0
    assert "dryfork refused" in done.stderr
    assert len(report) == 2 and report[1].startswith("refused")


def test_another_local_port_is_refused(fork, tmp_path):
    with socket.create_server(("127.0.0.1", 0)) as other:
        port = other.getsockname()[1]
        done, _ = run(f"import socket; socket.create_connection(('127.0.0.1', {port}))", fork, tmp_path)
    assert "dryfork refused a connection" in done.stderr


@pytest.mark.parametrize(
    "call",
    [
        "gethostbyname('archive.chain.opentensor.ai')",
        "gethostbyname_ex('archive.chain.opentensor.ai')",
        "gethostbyaddr('192.0.2.1')",
        "socket(socket.AF_INET, socket.SOCK_DGRAM).sendmsg([b'x'], [], 0, ('192.0.2.1', 53))",
    ],
)
def test_older_calls_are_refused(call, fork, tmp_path):
    done, report = run(f"import socket; socket.{call}", fork, tmp_path)
    assert "dryfork refused" in done.stderr
    assert report[1].startswith("refused")


def test_udp_and_ipv6_are_refused(fork, tmp_path):
    udp = "import socket; socket.socket(socket.AF_INET, socket.SOCK_DGRAM).sendto(b'x', ('192.0.2.1', 53))"
    v6 = "import socket; socket.socket(socket.AF_INET6).connect(('::1', 443))"
    for code in (udp, v6):
        assert "dryfork refused" in run(code, fork, tmp_path)[0].stderr


def test_a_child_python_is_guarded_too(fork, tmp_path):
    inner = "import socket; socket.create_connection(('192.0.2.1', 443), 5)"
    done, report = run(
        f"import subprocess, sys; subprocess.run([sys.executable, '-c', {inner!r}])", fork, tmp_path
    )
    assert "dryfork refused" in done.stderr
    assert report.count("loaded") == 2


def test_the_users_own_sitecustomize_still_runs(fork, tmp_path):
    (tmp_path / "sitecustomize.py").write_text("import builtins; builtins.mine = 'yes'")
    env = guarded_env(fork, base={"PYTHONPATH": str(tmp_path)})
    done = subprocess.run(
        [sys.executable, "-c", "print(mine)"],
        env=env,
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    assert done.stdout.strip() == "yes", done.stderr


def test_two_copies_of_dryfork_do_not_load_each_other(fork, tmp_path):
    copy = tmp_path / "dryfork"
    shutil.copytree(STARTUP.parent, copy)
    env = guarded_env(fork, base={"PYTHONPATH": str(copy / "startup")})
    done = subprocess.run(
        [sys.executable, "-c", "print('ok')"],
        env=env,
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    assert done.stdout.strip() == "ok", done.stderr


def test_a_program_that_skips_startup_files_reports_nothing(fork, tmp_path):
    """`python -S` skips the hook. The launcher sees that because "loaded" is missing from the report."""
    done, report = run("print('ran')", fork, tmp_path, "-S")
    assert done.stdout.strip() == "ran"
    assert report == []


def test_a_wrong_address_stops_the_program(tmp_path, fork):
    done, _ = run("print('ran')", fork, tmp_path, DRYFORK_ALLOW="0.0.0.0:1")
    assert "must be 127.0.0.1" in done.stderr
    assert done.returncode == 5
    assert "ran" not in done.stdout
