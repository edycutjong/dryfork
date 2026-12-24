# dryfork

Fork Bittensor onto your laptop: a subnet's real state, the chain's own runtime, one real epoch. Change one thing, run the
epoch again, and read who gains and who loses.

On mainnet, a changed setting shows who gains and who loses when the next epoch pays. dryfork shows it before you send
anything, for an epoch that already happened. It is not a forecast of the next one, and every report says so.

**Try it in a browser, nothing to install:** <https://dryfork.vercel.app/>

## Ask what a change does

Needs Node 22.18 or newer. The first command uses the snapshot of subnet 114 that comes with the package, and reads nothing from the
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
laptop ([`evidence/bench.json`](evidence/bench.json)). Without `--offline` dryfork takes the subnet's newest finished epoch from a
public archive node, and has to read its state first: 57.1 to 60.5 seconds for the same question from an empty cache, in 5 runs
in which the node never asked us to slow down. When it does, the same can take many minutes.

| Change                           | Example                           |
| -------------------------------- | --------------------------------- |
| a setting that acts in the epoch | `--set epoch_consensus=null`      |
| how the output is divided        | `--split miner=33,validator=rest` |
| a validator that goes quiet      | `--silence 0`                     |
| stake added or taken away        | `--stake 0=+100`                  |
| weights of a validator           | `--weights weights.json`          |

- **The same epoch runs twice**, unchanged and changed. The unchanged one is compared with what mainnet stored, byte for
  byte, and the counts are printed.
- **Every storage value we set by hand for these two epochs is listed** under "edits we made", with what it was before.
- **A value that is in force already is called that.** A loss of 0.000001 alpha or less is rounding and is not counted.
- `--fail-if-loss 10%` ends with exit code 7 when a slot would lose more, for a check in CI. There is a
  [GitHub Action](action/action.yml) for that. `--json` prints the report in a [published format](schemas).
- A setting that decides nothing in an epoch is refused with the reason (exit 8). A value or a sender the chain refuses is
  refused with the chain's own error (exit 9). The freeze window and the owner's waiting time are put aside for that one
  call and listed; "sending it" says from which block mainnet would take it.

For `--split`, dryfork divides the epoch's full pots again. We checked that rule on the latest split change of each of
the 58 subnets whose owner made one in the 90 days before block 9,780,432. 54 could be scored. In each of them the miners' pot,
the owner's pot, and the validators' and root's pots taken together were within 0.000001 alpha of what the rule gives. The line
between validators and root moves by itself from epoch to epoch: the validators' pot alone was off by up to 0.13 alpha. The
other four are listed with the reason ([`evidence/split-check.json`](evidence/split-check.json)). This is arithmetic on
mainnet's own numbers, not a fork run.

`--mode tempo` leaves our rule out. It starts after the last real epoch, builds new blocks on both sides, lets the chain fill
the pots by itself, and then runs the epoch. Mainnet never had those blocks, so there is nothing to check them against, and
nobody sends new weights in them; the report says both. We ran the split above in both modes, with 36 of the 360 blocks: all 10
miners change by the same -42.66%, and each validator's change, new pay over old, is within 0.32% of the other mode's. That took
4.4 minutes with the state of the chain already on disk
([`evidence/split-modes-114.json`](evidence/split-modes-114.json)).

### One change an owner really made

In block 9,779,022 the owner of subnet 114 raised the miners' share from 52% to 71.5% and lowered the validators' from 30% to
10.5%. We ran the first epoch paid wholly under the new split, block 9,779,393, with that change and without it. The side with
it equals mainnet in 440 of 440 values. Slot by slot, in [`evidence/real-split-114.json`](evidence/real-split-114.json):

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

It downloads both released binaries and checks their SHA-256 against the release's manifest. Then it takes the subnet's last
epoch before the newer one went live, runs it under the older one, and again with the newer one going live in that block,
migrations included. Releases in between are compared pair by pair.

## Repeat a past epoch and check it against mainnet

```sh
npx github:edycutjong/dryfork prove --netuid 114 --block 9780113
npx github:edycutjong/dryfork prove --row C1      # one row of the published list
```

The [list of rows](evidence) and its hash were committed before the first recorded result: 117 past epochs, and 18 real
changes by subnet owners that are made again on the fork. Results are in
[`evidence/proof.jsonl`](evidence/proof.jsonl), one line per row.

- **The 18 owner changes are done.** They are on 17 subnets and 12 versions of the runtime. In 17 of them the change made a
  difference, and all 17 came out equal to mainnet: 6 under Yuma consensus, 11 under `null`. One made no difference. Two were
  equal only with their block's own transactions.
- **The 117 epochs are still running.**

Row C5 could not run at first: the list gives no value for it, and our check expected one. We fixed the check and ran it again.
The first eight epoch rows could not run either: with `--set`, a bug of ours asked for subnet 0 instead of the row's own subnet.
We fixed that, added a test over all 117 rows, and started them again. The first lines of these nine rows are in the history.

If a value differs, the block's own transactions may be the reason. dryfork then builds the block again with them, says so in
the verdict, and lists every transaction it could not apply.

## Use btcli and the SDK on the fork

```sh
npm install -g github:edycutjong/dryfork
dryfork up --netuid 114                    # a local node; keep it running
dryfork delegate owner                     # in another terminal: a public test key may now act for the owner
dryfork run -- btcli subnets list
dryfork run -- python my_script.py
dryfork as owner -- adminUtils.sudoSetTempo 114 360
```

`dryfork run` starts the program with an empty home, a test wallet, and a guard that refuses Python's sockets every network
address but this fork's. That matters: in the version we checked, 11.3.16, the SDK's `Subtensor()` without arguments ignores the
`BT_*` network variables and goes to mainnet. [`scripts/check-clients.mjs`](scripts/check-clients.mjs) runs the published
`btcli` and SDK on a local fork: a transfer, an owner's setting changed and read back, weights, a bare `Subtensor()`, and a
node killed half way. [`scripts/check-escape.mjs`](scripts/check-escape.mjs) puts a recorder in the place of every other
address Python's sockets ask for, and runs each program with and without the guard. Without it, a bare `Subtensor()` tries three public hosts;
with it, none ([`evidence/escape.json`](evidence/escape.json)).

## What it will not do

- **It never writes to the real chain.** Requests pass one guard with a list of read methods. Everything else is refused
  on your machine, and a test covers every `author_*` call.
- **It never asks for a key.** Calls from an owner's address carry a placeholder signature that only the fork takes. The fork has
  a genesis hash of its own, so what you sign there is worth nothing on mainnet.
- **It never guesses.** A value the snapshot does not hold is never taken for empty: it is named, and the epoch stops. If only
  "sending it" lacks it, that line says it could not be confirmed.
- **It is polite to the public node.** At most three requests at a time, one shared pause when the node asks for it, then one
  request at a time until it is calm. The state a fork starts from is kept on disk and not
  read again; mainnet's values for the check are read each time.
- **It is not a sandbox.** The guard covers Python programs that load Python's start-up files. It does not cover connections
  opened by C or Rust code, a child process started with `python -I`, `-S` or `-E` or with an empty environment, or programs
  that are not Python. `dryfork run` says so before it starts a program that is not Python, and afterwards when no guard
  reported in.

## Layout

| Folder      | What is in it                                                  |
| ----------- | -------------------------------------------------------------- |
| `core`      | guard, storage loader, block builder, changes, pay, comparison |
| `cli`       | the `dryfork` command and the local node                       |
| `web`       | the same core in a browser: <https://dryfork.vercel.app/>      |
| `python`    | start-up guard for Python programs that use a fork             |
| `action`    | GitHub Action                                                  |
| `snapshots` | everything one epoch reads, in one file, with its checksum     |
| `evidence`  | the proof list, its results, and reports of real runs          |
| `schemas`   | JSON Schemas of the report, the proof rows and the snapshot    |

Checks: `npm run lint`, `npm run typecheck`, `npm test`, and `pip install -e '.[dev]' && npm run test:python`.
`npm run build && npm run preview -w web` serves the proof for a browser tab.

## Credits

The engine is [Chopsticks](https://github.com/AcalaNetwork/chopsticks) by Acala (Apache-2.0). The nearest neighbour is
subtensor's own `mainnet-clone`, which syncs the full state and is made for runtime pull requests. dryfork is MIT licensed;
see [NOTICE](NOTICE).
