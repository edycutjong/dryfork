"""The pytest fixture against the real state of subnet 114, with the network off. Needs Node and ``npm ci``."""

import socket
import subprocess
import sys

import pytest

from dryfork import Refused
from dryfork.pytest_plugin import ForkError

ALICE = "5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY"  # a published test key, not the owner
PUBLIC = ("192.0.2.1", 443)  # TEST-NET-1: if the guard let it through, the connect would only time out


def test_the_owner_changes_a_setting_on_a_fresh_fork(dryfork_fork):
    done = dryfork_fork.as_("owner", "adminUtils.sudoSetEpochConsensus", 114, "Null")
    assert done["error"] is None, done


def test_the_chain_still_says_who_may_call(dryfork_fork):
    with pytest.raises(ForkError) as refused:
        dryfork_fork.as_(ALICE, "adminUtils.sudoSetEpochConsensus", 114, "Null")
    assert refused.value.code == 9
    assert "BadOrigin" in str(refused.value)


def test_the_test_itself_can_reach_its_fork_and_nothing_else(dryfork_fork):
    socket.create_connection(("127.0.0.1", dryfork_fork.port), timeout=5).close()
    with pytest.raises(Refused):
        socket.create_connection(PUBLIC, timeout=1)
    with pytest.raises(Refused):
        socket.getaddrinfo("entrypoint-finney.opentensor.ai", 443)


def test_a_python_the_test_starts_is_held_too(dryfork_fork):
    code = f"import socket; socket.create_connection({PUBLIC}, timeout=1)"
    child = subprocess.run(
        [sys.executable, "-c", code], capture_output=True, text=True, timeout=30, check=False
    )
    assert child.returncode != 0 and "dryfork refused" in child.stderr, child.stderr


def test_what_if_reads_who_loses(dryfork_fork):
    report = dryfork_fork.what_if("--split", "owner=18,validator=41,miner=rest")
    lose = [s for s in report["slots"] if s["moved"] and s["after"] < s["before"]]
    assert len(lose) == 10
    assert report["control"]["equal"] == report["control"]["entries"]


def test_a_call_that_needs_what_the_snapshot_lacks_says_so(dryfork_fork):
    with pytest.raises(ForkError) as lacking:
        dryfork_fork.as_("uid:1", "adminUtils.sudoSetEpochConsensus", 114, "Null")
    assert lacking.value.code == 6
    assert "the snapshot does not hold the key System.Account" in str(lacking.value)


def test_without_the_fixture_other_servers_stay_reachable():
    # after the tests above, the hook is switched off again
    with socket.create_server(("127.0.0.1", 0)) as server:
        socket.create_connection(server.getsockname(), timeout=5).close()
