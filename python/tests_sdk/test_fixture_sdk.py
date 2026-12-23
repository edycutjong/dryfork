"""The pytest fixture with the Bittensor SDK as published, on the real state of subnet 114.

Two tests run with the network off; the one that sends weights is marked live and reads the public node.

Run with a Python that has bittensor==11.3.16 and this package:  python -m pytest python/tests_sdk
"""

import bittensor as bt
import bittensor.intents as intents
import pytest

from dryfork.pytest_plugin import Fork


def test_a_bare_subtensor_does_not_reach_mainnet(dryfork_fork: Fork):
    # bt.Subtensor() with no argument means the public network; in a test that uses the fixture it must not get there
    with pytest.raises(Exception, match="dryfork refused") as refused:
        bt.Subtensor().block  # noqa: B018
    print(refused.value)


def test_the_sdk_sees_what_the_owner_changed(dryfork_fork: Fork):
    chain = bt.Subtensor(network=dryfork_fork.url)
    before = chain.read("subnet_hyperparameters", netuid=114)
    assert (before["tempo"], before["epoch_consensus"]) == (360, 0)

    done = dryfork_fork.as_("owner", "adminUtils.sudoSetEpochConsensus", 114, "Null")
    assert done["error"] is None, done

    assert chain.read("subnet_hyperparameters", netuid=114)["epoch_consensus"] == 1


@pytest.mark.dryfork(live=True)  # sending weights reads more than the bundled snapshot holds
def test_the_sdk_sets_weights_for_a_real_validator(dryfork_fork: Fork):
    who = dryfork_fork.delegate("validator")
    chain = bt.Subtensor(network=dryfork_fork.url)
    wanted = intents.SetWeights(netuid=114, uids=[5, 180], weights=[0.25, 0.75], for_hotkey=who["account"])

    sent = chain.execute(wanted, dryfork_fork.wallet())

    assert sent.success, sent.message
    rows = chain.read("weights", netuid=114)
    assert sorted(rows[who["uid"]]) == [5, 180]
