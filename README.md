# dryfork

Fork Bittensor onto your laptop: a subnet's real state, the chain's own runtime, one real epoch. Change one thing, run the
epoch again, and read who gains and who loses.

A subnet owner who changes a setting finds out who gains and who loses after the next epoch, on mainnet. dryfork shows it
before, for an epoch that already happened. It is not a forecast of the next one, and every report says so.

This repository is under construction; everything below works today.

## Ask what a change does

Needs Node 22.18 or newer. The first command uses the snapshot of subnet 114 that comes with the package, and no network:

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

A first answer takes 17.6 seconds at most with the snapshot (5 runs, each from an empty cache, on an Apple laptop:
[`evidence/bench.json`](evidence/bench.json)). Without `--offline` it takes the subnet's newest finished epoch from a public archive node.

| Change                           | Example                           |
| -------------------------------- | --------------------------------- |
| a setting that acts in the epoch | `--set epoch_consensus=null`      |
| how the output is divided        | `--split miner=33,validator=rest` |
| a validator that goes quiet      | `--silence 0`                     |
| stake added or taken away        | `--stake 12=+100`                 |
| weights of a validator           | `--weights weights.json`          |

- **The same epoch runs twice**, unchanged and changed. The unchanged one is compared with what mainnet stored, byte for
  byte, and the counts are printed.
- **Every value we wrote ourselves is listed** under "edits we made", with what it was before.
- `--fail-if-loss 10%` ends with exit code 7 when a slot would lose more, for a check in CI. There is a
  [GitHub Action](action/action.yml) for that. `--json` prints the report in a [published format](schemas).
- A setting that decides nothing in an epoch is refused with the reason (exit 8), and what the chain would refuse is
  refused with the chain's own error (exit 9).

### One change an owner really made

In block 9,779,022 the owner of subnet 114 raised the miners' share from 52% to 71.5% and lowered the validators' from 30% to
10.5%. We ran the first epoch paid wholly under the new split, block 9,779,393, with that change and without it. The side with
it equals mainnet in 440 of 440 values. Slot by slot, in [`evidence/real-split-114.json`](evidence/real-split-114.json):

| Alpha in this epoch       | without the change | as it was |
| ------------------------- | ------------------ | --------- |
| miners                    | 187.2              | 257.4     |
| validators, root included | 108.0              | 37.8      |
| owner                     | 64.8               | 64.8      |

10 slots gained and 6 lost, counting those that moved by 1% or more.

## Compare two releases of the runtime

```sh
npx github:edycutjong/dryfork upgrade --netuid 114 --from v600 --to v601
```

It downloads both released binaries, checks their SHA-256 against the release's manifest, runs the subnet's last epoch under
the older one, and again with the newer one going live in that block, migrations included.

## Repeat a past epoch and check it against mainnet

```sh
npx github:edycutjong/dryfork prove --netuid 114 --block 9780113
npx github:edycutjong/dryfork prove --row C1      # one row of the published list
```

The [list of rows](evidence) was fixed, and its hash written down, before any of them had been run: 117 past epochs, and 18
real changes by subnet owners that are made again on the fork. Results so far are in
[`evidence/proof.jsonl`](evidence/proof.jsonl), one line per row; the run is not finished.

If a value differs, the block's own transactions may be the reason. dryfork then builds the block again with them, says so in
the verdict, and lists every transaction it could not apply.

## Use btcli and the SDK on the fork

```sh
dryfork up --netuid 114                    # a local node; keep it running
dryfork delegate owner                     # in another terminal: a public test key may now act for the owner
dryfork run -- btcli subnets list
dryfork run -- python my_script.py
dryfork as owner -- adminUtils.sudoSetTempo 114 360
```

`dryfork run` starts the program with an empty home, a test wallet, and a guard that lets Python's sockets reach this fork
and nothing else. That matters: the SDK's `Subtensor()` without arguments goes to mainnet whatever the environment says.
[`scripts/check-clients.mjs`](scripts/check-clients.mjs) runs the published `btcli` and SDK through all of it.

## What it will not do

- **It never writes to the real chain.** Requests pass one guard with a list of read methods. Everything else is refused
  on your machine, and a test covers every `author_*` call.
- **It never asks for a key.** Calls from an owner's address carry a placeholder signature that only the fork takes. The fork has
  a genesis hash of its own, so what you sign there is worth nothing on mainnet.
- **It never guesses.** A value the snapshot does not hold stops the run and is named. It is not taken for empty.
- **It is polite to the public node.** At most three requests at a time, one shared pause when the node asks for it, then one
  request at a time until it is calm. What was read is kept, so a second run reads far less.
- **It is not a sandbox.** The guard covers Python programs that load Python's start-up files. It does not cover connections
  opened by C or Rust code, a child process started with `python -I`, `-S` or `-E` or with an empty environment, or programs
  that are not Python. `dryfork run` says so when no guard reported in at all.

## Layout

| Folder      | What is in it                                                  |
| ----------- | -------------------------------------------------------------- |
| `core`      | guard, storage loader, block builder, changes, pay, comparison |
| `cli`       | the `dryfork` command and the local node                       |
| `web`       | the same core in a browser                                     |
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
