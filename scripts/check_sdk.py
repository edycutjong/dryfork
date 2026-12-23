"""What a normal SDK script does, on the fork that `dryfork run` put into the environment."""

import os
import sys

import bittensor as bt
import bittensor.intents as intents

netuid, validator, bob = int(sys.argv[1]), sys.argv[2], sys.argv[3]
chain = bt.Subtensor(network=os.environ["BT_NETWORK"])
wallet = bt.Wallet(name="alice", hotkey="default")

settings = chain.read("subnet_hyperparameters", netuid=netuid)
print("tempo", settings["tempo"])

sent = chain.execute(intents.Transfer(dest_ss58=bob, amount_tao=0.5), wallet)
assert sent.success, sent.message

wanted = intents.SetWeights(netuid=netuid, uids=[5, 180], weights=[0.25, 0.75], for_hotkey=validator)
result = chain.execute(wanted, wallet)
assert result.success, result.message
rows = [row for row in chain.read("weights", netuid=netuid).values() if len(row) == 2]
print("stored", rows)
assert rows, "the weights are not on the chain"
print("all done")
