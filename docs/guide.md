# Dryfork guide

Every command in full: what it does, how it was checked and where it stops. The short version is in the [README](../README.md).

- [Ask what a change does](#ask-what-a-change-does)
- [One change an owner really made](#one-change-an-owner-really-made)
- [Compare two releases of the runtime](#compare-two-releases-of-the-runtime)
- [Repeat a past epoch and check it against mainnet](#repeat-a-past-epoch-and-check-it-against-mainnet)
- [Build a past block again](#build-a-past-block-again)
- [In CI and in pytest](#in-ci-and-in-pytest)
- [Use btcli and the SDK on the fork](#use-btcli-and-the-sdk-on-the-fork)
- [What it will not do](#what-it-will-not-do)

## Ask what a change does

The first command uses the snapshot of subnet 114 that comes with the package, and reads nothing from the
chain:

```sh
npx github:edycutjong/dryfork what-if --netuid 114 --split owner=18,validator=41,miner=rest --offline
```

```
Subnet 114 (bitts.io): --split owner=18,validator=41,miner=rest
Epoch 9780113, which already happened. Not a forecast of the next one.

Lose (10)
  slot  180  miner               138.6 ->     79.48 alpha    -42.7%
  slot  182  miner               39.33 ->     22.55 alpha    -42.7%
  ...
  unchanged    equal to mainnet: 440 of 440 values, 174 of the 174 this epoch changed

Next: 10 slots would lose more than 10%. Tell them before you send this.
```

Once installed, `--split miner=33,validator=rest` was answered from the snapshot in 16.6 to 16.8 seconds in 5 runs on an M1 Max
laptop ([`evidence/bench.json`](../evidence/bench.json)). Without `--offline` dryfork takes the subnet's newest finished epoch from a public archive node, and has to read its state first. The same question about the same past epoch (`--block 9780113`) took 57.1 to 60.5 seconds that way, from an empty cache, in 5 runs
in which the node never asked us to slow down. When it does, the same can take many minutes.

| Change                           | Example                             |
| -------------------------------- | ----------------------------------- |
| a setting that acts in the epoch | `--set epoch_consensus=null`        |
| the shares of two mechanisms     | `--set mechanism_split=32768,32767` |
| how the output is divided        | `--split miner=33,validator=rest`   |
| a validator that goes quiet      | `--silence 0`                       |
| stake added or taken away        | `--stake 0=+100`                    |
| weights of a validator           | `--weights weights.json`            |

Settings that act in an epoch: `epoch_consensus`, `activity_cutoff_factor`, `mechanism_split`, `yuma3_enabled`,
`liquid_alpha_enabled`, `liquid_alpha_consensus_mode`, `alpha_values`, `bonds_moving_avg`, `bonds_penalty`, `kappa`, `max_validators`.

**The answer travels as a link.** The page writes the question into its address, with the epoch it answered for and, if you ask for one, a slot:
[subnet 44, both mechanisms paid equally, slot 155](https://dryfork.edycu.dev/?subnet=44&change=set+mechanism_split%3D32768%2C32767&block=9787743&slot=155).
Whoever opens it sees that slot's pay before and after.

**Offline for more subnets.** Subnet 114's state comes with the package. `dryfork snapshot pull --netuid 44` (or 1, 4, 8, 13, 51, 64, 80, 107) fetches the
state the page uses, 5 to 6 MB; after that `--offline` works for it too. These files hold what the page's own questions read. A question that
needs more is refused with the name of the missing key, never answered from a guess.

- **The same epoch runs twice**, unchanged and changed. The unchanged one is compared with what mainnet stored, byte for
  byte, and the counts are printed.
- **Every storage value we set by hand for these two epochs is listed** under "edits we made", with what it was before.
- **A value that is in force already is called that.** A loss of 0.000001 alpha or less is rounding and is not counted.
- `--fail-if-loss 10%` ends with exit code 7 when a slot would lose more, for a check in CI. The
  [GitHub Action](#in-ci-and-in-pytest) does that. `--json` prints the report in a [published format](../schemas).
- A setting that decides nothing in an epoch is refused with the reason (exit 8). A value or a sender the chain refuses is
  refused with the chain's own error (exit 9). The freeze window and the owner's waiting time are put aside for that one
  call and listed; "sending it" says from which block mainnet would take it.

For `--split`, dryfork divides the epoch's full pots again. We checked that rule on the latest split change of each of
the 58 subnets whose owner made one in the 90 days before block 9,780,432. 54 could be scored. In each of them the miners' pot,
the owner's pot, and the validators' and root's pots taken together were within 0.000001 alpha of what the rule gives. The line
between validators and root moves by itself from epoch to epoch: the validators' pot alone was off by up to 0.13 alpha. The
other four are listed with the reason ([`evidence/split-check.json`](../evidence/split-check.json)). This is arithmetic on
mainnet's own numbers, not a fork run.

`--mode tempo` leaves our rule out. It starts after the last real epoch, builds new blocks on both sides, lets the chain fill
the pots by itself, and then runs the epoch. Mainnet never had those blocks, so there is nothing to check them against, and
nobody sends new weights in them; the report says both. We ran `--split owner=18,validator=41,miner=rest` in both modes, with 36 of the 360 blocks: all 10
miners change by the same -42.66%, and each validator's change, new pay over old, is within 0.32% of the other mode's. That took
4.4 minutes with the state of the chain already on disk
([`evidence/split-modes-114.json`](../evidence/split-modes-114.json)).

## One change an owner really made

The owner of subnet 107 moved the shares of its two competitions (mechanisms) from 90/10 to 85/15 in block 9,759,961. We took that change out, made
it again through dryfork, and ran the epoch. One slot gained 50%, 22 lost about 5.6%, and all 30 paid slots got what mainnet paid them, to
the last digit. Mainnet's column is read from its own block, not from the fork
([`evidence/owner-case-107.json`](../evidence/owner-case-107.json); `node scripts/owner-case.mjs M2` makes it again).

A change of the split is another kind: dryfork divides the pots by its own rule first. In block 9,779,022 the owner of subnet 114 raised the miners' share from 52% to 71.5% and lowered the validators' from 30% to
10.5%. We ran the first epoch paid wholly under the new split, block 9,779,393, with that change and without it. The side with
it equals mainnet in 440 of 440 values. Slot by slot, in [`evidence/real-split-114.json`](../evidence/real-split-114.json):

| Alpha in this epoch       | without the change | as it was |
| ------------------------- | ------------------ | --------- |
| miners                    | 187.2              | 257.4     |
| validators, root included | 108.0              | 37.8      |
| owner                     | 64.8               | 64.8      |

10 slots gained and 6 lost, counting those that moved by 1% or more and are paid at least 0.001 alpha.

## Compare two releases of the runtime

```sh
npx github:edycutjong/dryfork upgrade --netuid 114 --from v600 --to v601
```

It downloads both released binaries and checks their SHA-256 against the hash the release itself names: in its upgrade manifest, or in its build digest for releases that have no manifest, such as v502. Then it takes the subnet's last
epoch before the newer one went live, runs it under the older one, and again with the newer one going live in that block,
migrations included. Releases in between are compared pair by pair.

**Was it the upgrade?** For two slots, yes. We ran v501 against v502 on subnets 114, 44, 80 and 13. Two slots moved by 1% or more, both
validators, both with unchanged dividends in the chain. Mainnet's next epochs under v502 paid what the fork had computed:

| Alpha paid per million dividend points | mainnet, v501 | the fork, same epoch, v502 | mainnet, next epochs, v502 |
| -------------------------------------- | ------------- | -------------------------- | -------------------------- |
| Subnet 44, slot 112 (−12.95%)          | 92.22         | 80.28                      | 80.29, then 80.26          |
| Subnet 13, slot 77 (−10.68%)           | 198.03        | 176.88                     | 176.91                     |

We ran this after v502 had gone live, so it is a check and not a forecast. Four pairs of v507 and v508 were planned and did not finish; that, too, is in [`evidence/upgrade-502.json`](../evidence/upgrade-502.json).

## Repeat a past epoch and check it against mainnet

```sh
npx github:edycutjong/dryfork prove --netuid 114 --block 9780113
npx github:edycutjong/dryfork prove --row C1      # one row of the published lists
```

Each [list](../evidence) and its hash were committed before any of its own rows ran: 117 past epochs, and two lists of real changes by
subnet owners, made again on the fork: 18 of a setting and 6 of the split between mechanisms. These are the changes of 90 days
that the chain still records; it keeps the latest per owner, subnet and kind. Results are in
[`evidence/proof.jsonl`](../evidence/proof.jsonl), one line per row.

The counts are in the [README](../README.md#repeat-a-past-epoch-and-check-it-against-mainnet).

Row C5 could not run at first: the list gives no value for it, and our check expected one. We fixed the check and ran it again.
The first eight epoch rows could not run either: with `--set`, a bug of ours asked for subnet 0 instead of the row's own subnet.
We fixed that, added a test over all 117 rows, and started them again. The first lines of these nine rows are in the history.

If a value differs, the block's own transactions may be the reason. dryfork then builds the block again with them, says so in
the verdict, and lists every transaction it could not apply.

## Build a past block again

```sh
npx github:edycutjong/dryfork replay 9780000
```

It forks the block before, runs the block's own transactions in order, and compares every value the fork wrote with mainnet's.
For block 9,780,000 5,745 of 5,754 values were the same bytes as mainnet's
([`evidence/replay-9780000.json`](../evidence/replay-9780000.json)). The other nine are named. They are the block's own records
(events, weight, digest, Ethereum block data) and three values of the randomness beacon: 4 of the 16 transactions carry beacon
pulses, and the fork's engine lacks the function that checks them. Values that only mainnet wrote, such as what those four stored, are not in this count.

## In CI and in pytest

A pull request that changes a subnet's settings can fail when a slot would lose too much:

```yaml
- uses: edycutjong/dryfork/action@main
  with:
    netuid: 114
    change: --split miner=33,validator=rest
    fail-if-loss: 10
    offline: "true" # saved state of 114 or one of nine other subnets; leave it out to read the newest epoch
```

The change can also be a file in your repository, so that new weights are tried before a validator sets them:
`change: --weights weights.json`, with `[{"validator": 0, "weights": {"180": 0.5, "182": 0.5}}]` in the file. Leave `offline` out for this:
the saved states hold few validators' accounts, and dryfork then stops and names the missing storage key ([limit 11](../README.md#honest-limits): a change through
the Action with a live node is not tested yet).

A test can have a fork of its own. After the `pip install` in the [README](../README.md#installation), or `pip install git+https://github.com/edycutjong/dryfork` with
the two commands under [btcli and the SDK](#use-btcli-and-the-sdk-on-the-fork):

```python
def test_owner_can_switch_consensus(dryfork_fork):
    dryfork_fork.as_("owner", "adminUtils.sudoSetEpochConsensus", 114, "Null")
    report = dryfork_fork.what_if("--set", "epoch_consensus=null")
    assert report["control"]["equal"] == report["control"]["entries"]
```

By default the fixture starts from the bundled state of subnet 114 with the network off, and the test process can connect to
nothing but its fork. Offline, owner calls through `as_` and the SDK's ordinary reads work. Sending transactions with the SDK, or
building more than four blocks, needs `@pytest.mark.dryfork(live=True)`, which reads the missing state from the public node.

## Use btcli and the SDK on the fork

```sh
npm pack github:edycutjong/dryfork && npm install -g ./dryfork-*.tgz   # npm cannot install it -g straight from git
dryfork up --netuid 114                    # a local node; keep it running
dryfork delegate owner                     # in another terminal: a public test key may now act for the owner
dryfork run -- btcli subnets list
dryfork run -- python my_script.py
dryfork as owner -- adminUtils.sudoSetTempo 114 360
```

`btcli` and the SDK are not part of dryfork: install them as you do today. `dryfork run` starts the program with an empty home, a test wallet, and a guard that refuses it every network
address but this fork's: `dryfork run -- node my_script.js` is held as `btcli` is. `--no-fence` holds only Python, for a program that also
needs another address, such as a database. That matters: in the version we checked, 11.3.16, the SDK's `Subtensor()` without arguments ignores the
`BT_*` network variables and goes to mainnet. [`scripts/check-clients.mjs`](../scripts/check-clients.mjs) runs the published
`btcli` and SDK on a local fork: a transfer, an owner's setting changed and read back, weights, a bare `Subtensor()`, and a
node killed half way. [`scripts/check-escape.mjs`](../scripts/check-escape.mjs) puts a recorder in the place of every other
address Python's sockets ask for, and runs each program with and without the guard. Without it, a bare `Subtensor()` tries three public hosts;
with it, none ([`evidence/escape.json`](../evidence/escape.json)).

## What it will not do

- **It never writes to the real chain.** Requests pass one guard with a list of read methods. Everything else is refused
  on your machine, and a test covers every `author_*` call.
- **It never asks for a key.** Calls from an owner's address carry a placeholder signature that only the fork takes. The fork has
  a genesis hash of its own, so what you sign there is worth nothing on mainnet.
- **It never guesses.** A value the snapshot does not hold is never taken for empty: it is named, and the epoch stops. If only
  "sending it" lacks it, that line says it could not be confirmed.
- **It is polite to the public node.** At most three requests at a time, one shared pause when the node asks for it, then one
  request at a time until it is calm; a node that objects again gets a longer pause. The state a fork starts from is kept on disk and not
  read again; mainnet's values for the check are read each time.
- **It does not let a program leave its fork.** `dryfork run` holds any program, in any language, and all it starts, to the fork's one
  address: with the macOS sandbox, or with a network namespace on Linux. Where the system has neither (Windows, a locked-down
  container, Ubuntu 24.04 until you allow unprivileged user namespaces), only Python's own sockets are held, and it says so before it starts. It guards the network, not your files:
  [SECURITY.md](../SECURITY.md#the-guard-is-not-a-sandbox-for-hostile-code) has the limits.

[SECURITY.md](../SECURITY.md) has the two rules to keep, what leaves your machine, and how to report a problem.
