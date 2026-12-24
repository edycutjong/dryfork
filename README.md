<div align="center">
  <img src="docs/assets/icon.svg" alt="dryfork icon" width="72">
  <h1>dryfork 🌊</h1>
  <p><em>See who gains and who loses before you change your subnet.</em></p>

[![CI](https://github.com/edycutjong/dryfork/actions/workflows/ci.yml/badge.svg)](https://github.com/edycutjong/dryfork/actions/workflows/ci.yml)

  <a href="https://dryfork.vercel.app/">
    <picture>
      <source media="(max-width: 600px)" srcset="docs/assets/readme-hero-mobile.png">
      <img src="docs/assets/readme-hero-animated.svg" alt="Dryfork: one river splits in two; on the dry side, some threads run wide and some run thin. Subnet 44 with one setting changed: miner 155 falls 50%, validator 65 falls 51%, validator 184 gains 138%, and half the miners’ pay goes to nobody." width="100%">
    </picture>
  </a>

When a subnet owner changes a setting, miners and validators usually find out what it did to their pay when it has happened.
dryfork tries the change first: on a copy of the subnet, in a past epoch, run by Bittensor's own released runtime. It is not a simulator.
You read who gains and who loses, slot by slot, and the unchanged copy is compared with mainnet every time. One line, no key:

```sh
npx github:edycutjong/dryfork what-if --netuid 114 --split owner=18,validator=41,miner=rest --offline
```

For your own subnet, change the number and drop `--offline`: it then reads a public node, so give it a minute or more.

[![Live Demo](https://img.shields.io/badge/🚀_Live-Demo-06b6d4?style=for-the-badge)](https://dryfork.vercel.app/)
[![Proof](https://img.shields.io/badge/🔍_Proof-Page-10b981?style=for-the-badge)](https://dryfork.vercel.app/proof/)
[![Pitch Deck](https://img.shields.io/badge/📽️_Pitch-Deck-7A2A8C?style=for-the-badge)](https://dryfork.vercel.app/pitch/)
[![Built for Bittensor Global Hackathon](https://img.shields.io/badge/HackQuest-Bittensor_Global_Hackathon-8b5cf6?style=for-the-badge)](https://www.hackquest.io/hackathons/2026-Bittensor-Global-Hackathon)

[![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/edycutjong/dryfork)

![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat&logo=typescript&logoColor=white)
![Node](https://img.shields.io/badge/Node-22.18+-5FA04E?style=flat&logo=nodedotjs&logoColor=white)
![Python](https://img.shields.io/badge/Python-3.10+-3776AB?style=flat&logo=python&logoColor=white)
![Chopsticks](https://img.shields.io/badge/engine-Chopsticks_1.6.5-2f7d4f?style=flat)
![Bittensor](https://img.shields.io/badge/Bittensor-subtensor_runtime-black?style=flat)
[![License](https://img.shields.io/badge/License-MIT-yellow?style=flat)](LICENSE)

</div>

---

| Repeated on a fork, compared with what mainnet stored  | Equal to mainnet                                                         | Values           |
| ------------------------------------------------------ | ------------------------------------------------------------------------ | ---------------- |
| 117 past epochs, 62 subnets, 4 runtime versions        | **117 of 117** (19 only with their block's own transactions)             | 54,158 of 54,158 |
| 24 changes owners really made, 21 subnets, 16 runtimes | **24 of 24** (3 only with their block's transactions; 1 altered nothing) | 12,212 of 12,212 |

<sub>Each list and its hash were committed before any of its own rows ran. One command repeats any row. [Every row](evidence/proof.jsonl) · [proof page](https://dryfork.vercel.app/proof/)</sub>

**Judging this?** The six Track 2 criteria, each with where to check it, are in one [table](#-track-2-developer-tools--infrastructure-integration).

## 📸 See it in Action

[![A map with one blue river, Bittensor's mainnet. A purple dashed fork is laid over it and turns blue slot by slot: 454 of 454 values equal mainnet's. Then one setting is changed and the fork breaks away: half the miners' pay goes to nobody, 3 miners and 7 validators lose, 1 validator gains 138%.](docs/broll.gif)](https://dryfork.vercel.app/)

One real run of the live page on subnet 44, nothing cut out; sped-up and slow parts are labelled. Its numbers are in
[`evidence/broll-run.json`](evidence/broll-run.json). **Try it in a browser, nothing to install:** <https://dryfork.vercel.app/>

## 💡 The Problem & Solution

### The Problem

On mainnet, a changed setting shows who gains and who loses when the next epoch pays. A subnet owner finds out after it has
happened to their miners and validators. A new runtime release can change what a subnet pays without the subnet changing anything.

### The Solution

dryfork shows it before you send anything, for an epoch that already happened. It is not a forecast of the next one, and every
report says so. Two questions it answers: _what happens to my miners if I change this?_ and _was it the upgrade that changed my
subnet?_

**Go to market: who it is for, and how it reaches them.** Three people have this question: a subnet owner before a settings change, a miner or
validator who sees a proposed change, and a developer whose subnet code must survive the next runtime release. The owner opens
the page, and nothing has to be installed. The developer adds the Action or the fixture, and it runs on every pull request. A `watch`
workflow is scheduled to compare each new release with the one before it, on subnets 114, 44 and 80, and to put the result on the
[proof page](https://dryfork.vercel.app/proof/); the one comparison recorded so far was started by hand. dryfork is free and MIT licensed; the next steps are packages on npm and PyPI,
and state files for more subnets.

## 🏗️ Architecture & Tech Stack

[![Mainnet’s real state passes a guard that only reads, is kept in a store and is copied. Chopsticks runs the same epoch on both copies, one as it was and one with your change, which may be a new runtime. The unchanged side is checked against what mainnet stored, and the changed side is compared with the unchanged one: who gains, who loses.](docs/architecture.png)](docs/architecture.html)

Blue is the chain's own, green is Chopsticks, black is ours, purple is your change.

| Layer             | What it is                                                                                                  |
| ----------------- | ----------------------------------------------------------------------------------------------------------- |
| State and runtime | read from a public archive node; releases from the chain's repository, checked by SHA-256                   |
| Block building    | [Chopsticks](https://github.com/AcalaNetwork/chopsticks) 1.6.5 (`@acala-network/chopsticks-core`)           |
| Ours              | TypeScript: read guard, storage loader, changes, pay, comparison, local node; Python guard and fixture      |
| Surfaces          | command line, local node for `btcli` and the SDK, pytest fixture, GitHub Action, the same core in a browser |

## 🏆 Track 2: Developer Tools & Infrastructure Integration

| Criterion (weight)                     | What to check                                                                                                                                                                                         |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Problem relevance (10%)                | [The problem](#the-problem). Release v501 → v502 moved two validators' pay with unchanged dividends ([below](#compare-two-releases-of-the-runtime))                                                   |
| Practical utility (25%)                | [Ask what a change does](#ask-what-a-change-does); [the page](https://dryfork.vercel.app/), no install                                                                                                |
| Technical execution, reliability (25%) | the proof table above; [Engineering Rigor](#-engineering-rigor): tests, refused attacks, limits                                                                                                       |
| Originality (10%)                      | It runs the chain's released runtime instead of re-implementing Yuma consensus, and checks the unchanged side against mainnet byte for byte. The nearest neighbour is subtensor's own `mainnet-clone` |
| Developer experience (15%)             | one line with `npx`; [five copy-paste recipes](llms.txt) for you or your coding agent; [exit codes](llms.txt) a script can branch on                                                                  |
| Interoperability, extensibility (15%)  | unmodified `btcli` and SDK ([checked](evidence/clients.json)); [pytest fixture and Action](#in-ci-and-in-pytest); JSON with [published schemas](schemas)                                              |

How the engine is used: [`core/src/engine.ts`](core/src/engine.ts) builds a Chopsticks `Blockchain` whose `Api` reads through our
own provider (our state store and read guard), makes `Block`s on it and calls the runtime with `Block.call`.
`@acala-network/chopsticks-core` and `chopsticks-executor` are used unmodified, as dependencies.

## ⛓️ Live Deployment

**No wallet needed anywhere: dryfork only reads from the real chain.** There is no contract and no transaction to show.

| What       | Where                               |
| ---------- | ----------------------------------- |
| The page   | <https://dryfork.vercel.app/>       |
| Proof page | <https://dryfork.vercel.app/proof/> |
| Pitch deck | <https://dryfork.vercel.app/pitch/> |

## 📊 Engineering Rigor

| Measure                                  | Result                                                                                                                                                            |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tests on recorded chain data, no network | 284 TypeScript and 23 Python                                                                                                                                      |
| Lines of `core` and `cli` the tests run  | 84.9%, not counting code run in a child process ([`evidence/coverage.json`](evidence/coverage.json))                                                              |
| Cold answer from the bundled snapshot    | 16.6 to 16.8 s in 5 runs, M1 Max ([`evidence/bench.json`](evidence/bench.json))                                                                                   |
| Plain Chopsticks on the same epoch block | no block in 45 minutes; dryfork had a checked epoch in 42.6 s, reading from the node ([`evidence/baseline.json`](evidence/baseline.json), one run on one machine) |
| Published `btcli` and SDK on a fork      | 14 of 14 checks ([`evidence/clients.json`](evidence/clients.json))                                                                                                |

### Attacks defeated

| Control                                                   | Why it matters                                 | Test                                                              |
| --------------------------------------------------------- | ---------------------------------------------- | ----------------------------------------------------------------- |
| Writing calls are refused before they reach the real node | a tool on real state must never send to it     | [`core/test/guard.test.ts:31`](core/test/guard.test.ts#L31)       |
| A method spelled differently is refused                   | the read list cannot be slipped past           | [`core/test/guard.test.ts:43`](core/test/guard.test.ts#L43)       |
| A key the snapshot lacks is named, never read as empty    | a silent zero would give a wrong pay report    | [`core/test/snapshot.test.ts:37`](core/test/snapshot.test.ts#L37) |
| A snapshot with one changed bit is refused                | results stand on the state they were read from | [`core/test/snapshot.test.ts:81`](core/test/snapshot.test.ts#L81) |
| A runtime runs only with the checksum its release names   | a swapped binary would decide pay              | [`core/test/releases.test.ts:23`](core/test/releases.test.ts#L23) |
| The local node refuses web pages and writing calls        | a browser tab must not drive your fork         | [`cli/test/offline.test.ts:84`](cli/test/offline.test.ts#L84)     |
| A guarded program cannot reach a public host              | a bare Subtensor() goes to mainnet by itself        | [`cli/test/run.test.ts:206`](cli/test/run.test.ts#L206)           |

### Honest limits

1. It does not predict what other people do next. It answers what the chain would do with this state and this change, not what miners will do.
2. Your off-chain code (miners' answers, a validator's scoring) runs only if you run it against the fork.
3. A new block on the fork holds only a timestamp (12 s after the last) and the transactions you send; a replayed block holds the real block's own.
4. The engine is Chopsticks. Our work is the Bittensor part: loading, compatibility, comparison, reports, proof.
5. Chopsticks 1.6.5 lacks a host function, so beacon pulses (`drand.writePulse`) cannot run in a replay.
6. The chain refuses a consensus-mode change while hidden weight commits wait, and so does the fork (exit 9).
7. Public nodes throttle. A question that is answered in a minute from an empty cache can take many minutes.
8. The offline local node holds what its first 4 blocks read. After that it names the missing key; run `up` without `--offline`.
9. The `dryfork run` guard is not a sandbox: it covers Python's sockets only (details under [What it will not do](#what-it-will-not-do)).
10. The page was checked in Chrome and in the engines of Safari and Firefox, all on one Mac ([`evidence/engines.json`](evidence/engines.json)). Not on a real phone.
11. Not tested: a full 360-block `--mode tempo` run, an epoch the chain had put off, a change tried through the Action with a live node (CI runs the Action's live proof without a change), the dev container in Codespaces.
12. The split rule behind `--split` was checked against mainnet by arithmetic only. On a fork it was compared with `--mode tempo` for one split on one subnet, over 36 of 360 blocks.
13. Scheduled jobs are new: one `watch` run has succeeded on its own; the nightly proof job has not yet run on its schedule. Its rows so far were started by hand, and the proof page says so.

## 🚀 Getting Started

### Prerequisites

Node 22.18 or newer. npm warns because Chopsticks asks for Node 24; dryfork's tests run on 22 and the Action uses 24. Python 3.10 or newer for the pytest fixture (CI tests 3.12).
No key, no account, no environment variable and no TAO.

### Installation

Nothing to install for the page, or for one question with `npx` (the line at the top). To work on the code:

```sh
git clone https://github.com/edycutjong/dryfork && cd dryfork
npm ci                                      # the command line tool runs from source: node cli/src/bin.ts --help
npm test                                    # 284 tests on recorded chain data, no network
python3 -m venv .venv && . .venv/bin/activate
pip install -e '.[dev]' && npm run test:python    # 23 tests: the fixture and the network guard
```

Or as a container, for the commands that answer and end:

```sh
docker run --rm ghcr.io/edycutjong/dryfork what-if --netuid 114 --set epoch_consensus=null --offline
```

`node cli/src/bin.ts doctor` checks the Node version, the free disk and what the public node answers.
[`llms.txt`](llms.txt) has five copy-paste recipes and the exit codes.

### Ask what a change does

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
laptop ([`evidence/bench.json`](evidence/bench.json)). Without `--offline` dryfork takes the subnet's newest finished epoch from a public archive node, and has to read its state first. The same question about the same past epoch (`--block 9780113`) took 57.1 to 60.5 seconds that way, from an empty cache, in 5 runs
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
[subnet 44, both mechanisms paid equally, slot 155](https://dryfork.vercel.app/?subnet=44&change=set+mechanism_split%3D32768%2C32767&block=9787743&slot=155).
Whoever opens it sees that slot's pay before and after.

**Offline for more subnets.** Subnet 114's state comes with the package. `dryfork snapshot pull --netuid 44` (or 80, or 13) fetches the
state the page uses, 5 to 6 MB; after that `--offline` works for it too. These files hold what the page's own questions read. A question that
needs more is refused with the name of the missing key, never answered from a guess.

- **The same epoch runs twice**, unchanged and changed. The unchanged one is compared with what mainnet stored, byte for
  byte, and the counts are printed.
- **Every storage value we set by hand for these two epochs is listed** under "edits we made", with what it was before.
- **A value that is in force already is called that.** A loss of 0.000001 alpha or less is rounding and is not counted.
- `--fail-if-loss 10%` ends with exit code 7 when a slot would lose more, for a check in CI. The
  [GitHub Action](#in-ci-and-in-pytest) does that. `--json` prints the report in a [published format](schemas).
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
nobody sends new weights in them; the report says both. We ran `--split owner=18,validator=41,miner=rest` in both modes, with 36 of the 360 blocks: all 10
miners change by the same -42.66%, and each validator's change, new pay over old, is within 0.32% of the other mode's. That took
4.4 minutes with the state of the chain already on disk
([`evidence/split-modes-114.json`](evidence/split-modes-114.json)).

### One change an owner really made

The owner of subnet 107 moved the shares of its two competitions (mechanisms) from 90/10 to 85/15 in block 9,759,961. We took that change out, made
it again through dryfork, and ran the epoch. One slot gained 50%, 22 lost about 5.6%, and all 30 paid slots got what mainnet paid them, to
the last digit. Mainnet's column is read from its own block, not from the fork
([`evidence/owner-case-107.json`](evidence/owner-case-107.json); `node scripts/owner-case.mjs M2` makes it again).

A change of the split is another kind: dryfork divides the pots by its own rule first. In block 9,779,022 the owner of subnet 114 raised the miners' share from 52% to 71.5% and lowered the validators' from 30% to
10.5%. We ran the first epoch paid wholly under the new split, block 9,779,393, with that change and without it. The side with
it equals mainnet in 440 of 440 values. Slot by slot, in [`evidence/real-split-114.json`](evidence/real-split-114.json):

| Alpha in this epoch       | without the change | as it was |
| ------------------------- | ------------------ | --------- |
| miners                    | 187.2              | 257.4     |
| validators, root included | 108.0              | 37.8      |
| owner                     | 64.8               | 64.8      |

10 slots gained and 6 lost, counting those that moved by 1% or more and are paid at least 0.001 alpha.

### Compare two releases of the runtime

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

We ran this after v502 had gone live, so it is a check and not a forecast. Four pairs of v507 and v508 were planned and did not finish; that, too, is in [`evidence/upgrade-502.json`](evidence/upgrade-502.json).

### Repeat a past epoch and check it against mainnet

```sh
npx github:edycutjong/dryfork prove --netuid 114 --block 9780113
npx github:edycutjong/dryfork prove --row C1      # one row of the published lists
```

Each [list](evidence) and its hash were committed before any of its own rows ran: 117 past epochs, and two lists of real changes by
subnet owners, made again on the fork: 18 of a setting and 6 of the split between mechanisms. These are the changes of 90 days
that the chain still records; it keeps the latest per owner, subnet and kind. Results are in
[`evidence/proof.jsonl`](evidence/proof.jsonl), one line per row.

- **The 24 owner changes are done.** They are on 21 subnets and 16 versions of the runtime. In 23 of them the change altered what the epoch stored, and in 14 of those it moved a slot's pay by 1% or more. All 23 came out equal to mainnet: 11 under Yuma consensus, 12 under `null`. 1 altered nothing. 3 were equal only with their block's own transactions.
- **Of the 117 epochs, 117 have run and 117 are equal to mainnet**, 19 of them only with their block's own transactions. None differs.

Row C5 could not run at first: the list gives no value for it, and our check expected one. We fixed the check and ran it again.
The first eight epoch rows could not run either: with `--set`, a bug of ours asked for subnet 0 instead of the row's own subnet.
We fixed that, added a test over all 117 rows, and started them again. The first lines of these nine rows are in the history.

If a value differs, the block's own transactions may be the reason. dryfork then builds the block again with them, says so in
the verdict, and lists every transaction it could not apply.

### Build a past block again

```sh
npx github:edycutjong/dryfork replay 9780000
```

It forks the block before, runs the block's own transactions in order, and compares every value the fork wrote with mainnet's.
For block 9,780,000 5,745 of 5,754 values were the same bytes as mainnet's
([`evidence/replay-9780000.json`](evidence/replay-9780000.json)). The other nine are named. They are the block's own records
(events, weight, digest, Ethereum block data) and three values of the randomness beacon: 4 of the 16 transactions carry beacon
pulses, and the fork's engine lacks the function that checks them. Values that only mainnet wrote, such as what those four stored, are not in this count.

### In CI and in pytest

A pull request that changes a subnet's settings can fail when a slot would lose too much:

```yaml
- uses: edycutjong/dryfork/action@main
  with:
    netuid: 114
    change: --split miner=33,validator=rest
    fail-if-loss: 10
    offline: "true" # saved state of subnet 114, 44, 80 or 13; leave it out to read the newest epoch
```

The change can also be a file in your repository, so that new weights are tried before a validator sets them:
`change: --weights weights.json`, with `[{"validator": 0, "weights": {"180": 0.5, "182": 0.5}}]` in the file. Leave `offline` out for this:
the saved states hold few validators' accounts, and dryfork then stops and names the missing storage key (limit 11: a change through
the Action with a live node is not tested yet).

A test can have a fork of its own. After the `pip install` above, or `pip install git+https://github.com/edycutjong/dryfork` with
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

### Use btcli and the SDK on the fork

```sh
npm pack github:edycutjong/dryfork && npm install -g ./dryfork-*.tgz   # npm cannot install it -g straight from git
dryfork up --netuid 114                    # a local node; keep it running
dryfork delegate owner                     # in another terminal: a public test key may now act for the owner
dryfork run -- btcli subnets list
dryfork run -- python my_script.py
dryfork as owner -- adminUtils.sudoSetTempo 114 360
```

`btcli` and the SDK are not part of dryfork: install them as you do today. `dryfork run` starts the program with an empty home, a test wallet, and a guard that refuses Python's sockets every network
address but this fork's. That matters: in the version we checked, 11.3.16, the SDK's `Subtensor()` without arguments ignores the
`BT_*` network variables and goes to mainnet. [`scripts/check-clients.mjs`](scripts/check-clients.mjs) runs the published
`btcli` and SDK on a local fork: a transfer, an owner's setting changed and read back, weights, a bare `Subtensor()`, and a
node killed half way. [`scripts/check-escape.mjs`](scripts/check-escape.mjs) puts a recorder in the place of every other
address Python's sockets ask for, and runs each program with and without the guard. Without it, a bare `Subtensor()` tries three public hosts;
with it, none ([`evidence/escape.json`](evidence/escape.json)).

### What it will not do

- **It never writes to the real chain.** Requests pass one guard with a list of read methods. Everything else is refused
  on your machine, and a test covers every `author_*` call.
- **It never asks for a key.** Calls from an owner's address carry a placeholder signature that only the fork takes. The fork has
  a genesis hash of its own, so what you sign there is worth nothing on mainnet.
- **It never guesses.** A value the snapshot does not hold is never taken for empty: it is named, and the epoch stops. If only
  "sending it" lacks it, that line says it could not be confirmed.
- **It is polite to the public node.** At most three requests at a time, one shared pause when the node asks for it, then one
  request at a time until it is calm; a node that objects again gets a longer pause. The state a fork starts from is kept on disk and not
  read again; mainnet's values for the check are read each time.
- **It is not a sandbox.** The guard covers Python programs that load Python's start-up files. It does not cover connections
  opened by C or Rust code, a child process started with `python -I`, `-S` or `-E` or with an empty environment, or programs
  that are not Python. `dryfork run` says so before it starts a program that is not Python, and afterwards when no guard
  reported in.

[SECURITY.md](SECURITY.md) has the two rules to keep, what leaves your machine, and how to report a problem.

## 🧪 Testing & CI

```sh
npm run lint && npm run typecheck && npm test   # npm run test:coverage adds the floor CI holds
pip install -e '.[dev]' && npm run test:python
npm run build && npm run preview -w web          # serves the proof for a browser tab
```

[CI](.github/workflows/ci.yml) runs lint, type check, both test suites and the build on every push to main and every pull
request, plus a gitleaks scan of the whole history, the packed package from an
empty folder with the network off, the Action (a change that must pass and one that must fail) and a live proof against mainnet.
It also holds a floor under test coverage, audits the dependencies, keeps the first screen of the page within a size budget,
and drives the page in Chrome, under its content security policy, with the public node gone or busy.
[CodeQL](.github/workflows/codeql.yml) is set up and runs once the repository is public.

## 📁 Project Structure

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

## 🗺️ Roadmap

- [x] One epoch repeated and compared, what-if, release comparison, replay, local node, browser page
- [x] pytest fixture, GitHub Action, scheduled release watcher
- [ ] Packages on npm and PyPI
- [ ] State files for more subnets
- [ ] The guard for programs that are not Python

## 📽️ Demo Materials

- Live: <https://dryfork.vercel.app/> and <https://dryfork.vercel.app/proof/>
- Pitch deck, ten slides: <https://dryfork.vercel.app/pitch/> (prints to PDF)
- The 12-second loop above, with its log: [`evidence/broll-run.json`](evidence/broll-run.json)

## 📄 License

MIT, see [LICENSE](LICENSE) and [NOTICE](NOTICE). To take part: [CONTRIBUTING.md](CONTRIBUTING.md).

## 🙏 Acknowledgments

The engine is [Chopsticks](https://github.com/AcalaNetwork/chopsticks) by Acala (Apache-2.0). The nearest neighbour is
subtensor's own `mainnet-clone`, which syncs the full state and is made for runtime pull requests.

**Made during the event.** All the code here was written for the 2026 Bittensor Global Hackathon; the first commit is of 23 December 2026, and there was no earlier version. Files from others in this repository: the fonts Alegreya, Alegreya Sans and Azeret Mono (OFL), copies of Bittensor's runtime v601 and v602 (Apache-2.0), and state read from the chain. Packages are listed in [`package.json`](package.json), licenses in [NOTICE](NOTICE).
