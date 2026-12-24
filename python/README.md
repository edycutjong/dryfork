# dryfork for pytest

A pytest fixture that gives a test its own fork of a Bittensor subnet: the subnet's real state, run by the chain's own released runtime.
While the test runs, its process can connect to that fork and to nothing else, so a bare `bittensor.Subtensor()` raises instead of reaching mainnet.

```python
def test_owner_can_switch_consensus(dryfork_fork):
    dryfork_fork.as_("owner", "adminUtils.sudoSetEpochConsensus", 114, "Null")
    report = dryfork_fork.what_if("--set", "epoch_consensus=null")
    assert report["control"]["equal"] == report["control"]["entries"]
```

The engine is the `dryfork` command line tool, which needs Node 22.18 or newer:

```sh
npm pack github:edycutjong/dryfork && npm install -g ./dryfork-*.tgz
```

By default the fixture starts from a saved state of subnet 114, with the network off. `@pytest.mark.dryfork(netuid=44, live=True)` reads
another subnet's newest state from a public node. The guard holds Python's own sockets; it is not a sandbox for code you do not trust.

- Try it in a browser, nothing to install: <https://dryfork.edycu.dev/>
- Every command and option: <https://github.com/edycutjong/dryfork/blob/main/docs/guide.md>
- MIT licensed. Not affiliated with the OpenTensor Foundation.
