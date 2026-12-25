<div align="center">
  <img src="docs/assets/icon-animated.svg" alt="dryfork icon" width="144">
  <h1>dryfork 🌊</h1>
  <p><em>See who gains and who loses before you change your subnet.</em></p>

[![CI](https://github.com/edycutjong/dryfork/actions/workflows/ci.yml/badge.svg)](https://github.com/edycutjong/dryfork/actions/workflows/ci.yml) [![Release](https://img.shields.io/github/v/release/edycutjong/dryfork?label=release&color=7A2A8C)](https://github.com/edycutjong/dryfork/releases) [![npm](https://img.shields.io/npm/v/dryfork?color=7A2A8C)](https://www.npmjs.com/package/dryfork) [![PyPI](https://img.shields.io/pypi/v/dryfork?color=7A2A8C)](https://pypi.org/project/dryfork/)

  <a href="https://dryfork.edycu.dev/">
    <picture>
      <source media="(max-width: 600px)" srcset="docs/assets/readme-hero-mobile.png">
      <img src="docs/assets/readme-hero-animated.svg" alt="Dryfork: one river splits in two; on the dry side, some threads run wide and some run thin. Subnet 44 with one setting changed: miner 155 falls 50%, validator 65 falls 51%, validator 184 gains 138%, and half the miners’ pay goes to nobody." width="100%">
    </picture>
  </a>

Change a subnet's settings on mainnet, and miners and validators find out what it did to their pay after it has happened.
dryfork tries the change first, on a copy of the subnet, in a past epoch, run by Bittensor's own released runtime. It is not a simulator.
You read who gains and who loses, slot by slot, and every run checks the unchanged copy against mainnet. One line, no key:

```sh
npx dryfork what-if --netuid 114 --set yuma3_enabled=on --offline
```

That turns on Yuma3, one switch, on subnet 114. The miners' total stays the same, but three small validators lose 75 to 89% and the owner's
own slot gains 22%, in the first epoch after it ([the report](evidence/yuma3-114.json)). You cannot read
that off the setting. For your own subnet, change the number and drop `--offline`: it then reads a public node, so give it a minute or more.

[![Live Demo](https://img.shields.io/badge/🚀_Live-Demo-06b6d4?style=for-the-badge)](https://dryfork.edycu.dev/)
[![Proof](https://img.shields.io/badge/🔍_Proof-Page-10b981?style=for-the-badge)](https://dryfork.edycu.dev/proof/)
[![Demo Video](https://img.shields.io/badge/▶_Demo-Video-FF0000?style=for-the-badge&logo=youtube&logoColor=white)](https://youtu.be/tYtNUNYLBZo)
[![Pitch Deck](https://img.shields.io/badge/📽️_Pitch-Deck-7A2A8C?style=for-the-badge)](https://dryfork.edycu.dev/pitch/)
[![Article](https://img.shields.io/badge/📝_Article-dev.to-0A0A0A?style=for-the-badge)](https://dev.to/edycutjong/i-replayed-bittensor-epochs-on-a-fork-and-checked-what-each-one-decided-against-mainnet-50ko)
[![Post on X](https://img.shields.io/badge/Post-on_X-000000?style=for-the-badge&logo=x&logoColor=white)](https://x.com/edycutjong/status/2136384393220653150)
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

<sub>Each list and its hash were committed before any of its own rows ran. One command repeats any row. [Every row](evidence/proof.jsonl) · [proof page](https://dryfork.edycu.dev/proof/)</sub>

**Judging this?** The six Track 2 criteria, each with where to check it, are in one [table](#-track-2-developer-tools--infrastructure-integration).

## 📸 See it in Action

[![A map with one blue river, Bittensor's mainnet. A purple dashed fork is laid over it and turns blue slot by slot: 454 of 454 values equal mainnet's. Then one setting is changed and the fork breaks away: half the miners' pay goes to nobody, 3 miners and 7 validators lose, 1 validator gains 138%.](docs/broll.gif)](https://dryfork.edycu.dev/)

One real run of the live page on subnet 44, nothing cut out; sped-up and slow parts are labelled. Its numbers are in
[`evidence/broll-run.json`](evidence/broll-run.json). **Try it in a browser, nothing to install:** <https://dryfork.edycu.dev/>

## 💡 The Problem & Solution

### The Problem

On mainnet, a changed setting shows who gains and who loses when the next epoch pays. A subnet owner finds out after it has
happened to their miners and validators. A new runtime release can change what a subnet pays without the subnet changing anything.

### The Solution

dryfork shows it before you send anything, for an epoch that already happened. It is not a forecast of the next one, and every
report says so. Two questions it answers: _what happens to my miners if I change this?_ and _was it the upgrade that changed my
subnet?_

**Next to the tools you may know.** They answer different questions, and a careful team can use more than one:

| Tool                                                                    | Runs on                                                                                                    | Use it to ask                                             |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| [simnet](https://github.com/sontrh/simnet)                              | a model of the chain in Python; in its own words "a model, not the runtime", compared with 107 real epochs | does my validator and miner code work? In fast unit tests |
| [mainnet-clone](https://www.bittensor.com/docs/internals/mainnet-clone) | a node you build, with the full state                                                                      | does my change to the runtime itself work?                |
| dryfork                                                                 | the chain's released runtime, on your subnet's real state, checked against what mainnet stored             | who on my subnet gains or loses if I change this?         |

**Go to market: who it is for, and how it reaches them.** Three people have this question: a subnet owner before a settings change, a miner or
validator who sees a proposed change, and a developer whose subnet code must survive the next runtime release. The owner opens
the page, and nothing has to be installed. The developer adds the Action or the fixture, and it runs on every pull request. A `watch`
workflow is scheduled to compare each new release with the one before it, on subnets 114, 44 and 80, and to put the result on the
[proof page](https://dryfork.edycu.dev/proof/). dryfork is free and MIT licensed; the tool is [on npm](https://www.npmjs.com/package/dryfork), the pytest fixture [on PyPI](https://pypi.org/project/dryfork/).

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

| Criterion (weight)                     | What to check                                                                                                                                                                                    |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Problem relevance (10%)                | [The problem](#the-problem). Release v501 → v502 moved two validators' pay with unchanged dividends ([below](#compare-two-releases-of-the-runtime))                                              |
| Practical utility (25%)                | [Ask what a change does](#ask-what-a-change-does); [the page](https://dryfork.edycu.dev/), no install                                                                                            |
| Technical execution, reliability (25%) | the proof table above; [Engineering Rigor](#-engineering-rigor): tests, refused attacks, limits                                                                                                  |
| Originality (10%)                      | It runs the chain's released runtime instead of re-implementing Yuma consensus, and checks the unchanged side against mainnet byte for byte. [Next to simnet and `mainnet-clone`](#the-solution) |
| Developer experience (15%)             | one line with `npx`; [five copy-paste recipes](llms.txt) for you or your coding agent; [exit codes](llms.txt) a script can branch on                                                             |
| Interoperability, extensibility (15%)  | unmodified `btcli` and SDK ([checked](evidence/clients.json)); [pytest fixture and Action](#in-ci-and-in-pytest); JSON with [published schemas](schemas)                                         |

How the engine is used: [`core/src/engine.ts`](core/src/engine.ts) builds a Chopsticks `Blockchain` whose `Api` reads through our
own provider (our state store and read guard), makes `Block`s on it and calls the runtime with `Block.call`.
`@acala-network/chopsticks-core` and `chopsticks-executor` are used unmodified, as dependencies.

## ⛓️ Live Deployment

**No wallet needed anywhere: dryfork only reads from the real chain.** There is no contract and no transaction to show.

| What       | Where                              |
| ---------- | ---------------------------------- |
| The page   | <https://dryfork.edycu.dev/>       |
| Proof page | <https://dryfork.edycu.dev/proof/> |
| Pitch deck | <https://dryfork.edycu.dev/pitch/> |

## 📊 Engineering Rigor

| Measure                                  | Result                                                                                                                                                            |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tests on recorded chain data, no network | 307 TypeScript and 23 Python                                                                                                                                      |
| Lines of `core` and `cli` the tests run  | 86.0%, not counting code run in a child process ([`evidence/coverage.json`](evidence/coverage.json))                                                              |
| Cold answer from the bundled snapshot    | 16.6 to 16.8 s in 5 runs, M1 Max ([`evidence/bench.json`](evidence/bench.json))                                                                                   |
| Plain Chopsticks on the same epoch block | no block in 45 minutes; dryfork had a checked epoch in 42.6 s, reading from the node ([`evidence/baseline.json`](evidence/baseline.json), one run on one machine) |
| Published `btcli` and SDK on a fork      | 14 of 14 checks ([`evidence/clients.json`](evidence/clients.json))                                                                                                |
| Newest epochs on runtime 602, 24 Dec UTC | 10 of 10 subnets equal to mainnet: 4,301 of 4,301 values, 2 with their block's transactions ([`evidence/final-check.jsonl`](evidence/final-check.jsonl))          |

### Attacks defeated

| Control                                                   | Why it matters                                 | Test                                                              |
| --------------------------------------------------------- | ---------------------------------------------- | ----------------------------------------------------------------- |
| Writing calls are refused before they reach the real node | a tool on real state must never send to it     | [`core/test/guard.test.ts:31`](core/test/guard.test.ts#L31)       |
| A method spelled differently is refused                   | the read list cannot be slipped past           | [`core/test/guard.test.ts:43`](core/test/guard.test.ts#L43)       |
| A key the snapshot lacks is named, never read as empty    | a silent zero would give a wrong pay report    | [`core/test/snapshot.test.ts:37`](core/test/snapshot.test.ts#L37) |
| A snapshot with one changed bit is refused                | results stand on the state they were read from | [`core/test/snapshot.test.ts:81`](core/test/snapshot.test.ts#L81) |
| A runtime runs only with the checksum its release names   | a swapped binary would decide pay              | [`core/test/releases.test.ts:23`](core/test/releases.test.ts#L23) |
| The local node refuses web pages and writing calls        | a browser tab must not drive your fork         | [`cli/test/offline.test.ts:84`](cli/test/offline.test.ts#L84)     |
| A guarded program, Python or not, cannot leave its fork   | a bare Subtensor() goes to mainnet by itself   | [`cli/test/run.test.ts:244`](cli/test/run.test.ts#L244)           |

### Honest limits

1. It does not predict what other people do next. It answers what the chain would do with this state and this change, not what miners will do.
2. Your off-chain code (miners' answers, a validator's scoring) runs only if you run it against the fork.
3. A new block on the fork holds only a timestamp (12 s after the last) and the transactions you send; a replayed block holds the real block's own.
4. The engine is Chopsticks. Our work is the Bittensor part: loading, compatibility, comparison, reports, proof.
5. Chopsticks 1.6.5 lacks a host function, so beacon pulses (`drand.writePulse`) cannot run in a replay.
6. The chain refuses a consensus-mode change while hidden weight commits wait, and so does the fork (exit 9).
7. Public nodes throttle. A question that is answered in a minute from an empty cache can take many minutes.
8. The offline local node holds what its first 4 blocks read. After that it names the missing key; run `up` without `--offline`.
9. The `dryfork run` guard holds the network, not your files, and only Python on Windows, in a locked-down container, or on Ubuntu 24.04 as it comes (details under [What it will not do](#what-it-will-not-do)). The pytest fixture holds Python's sockets only.
10. The page was checked in Chrome and in the engines of Safari and Firefox, all on one Mac ([`evidence/engines.json`](evidence/engines.json)). On a real phone it was tried once by hand: a Galaxy Note10+ with Samsung Internet ran an epoch on 25 December 2026. Not on an iPhone.
11. Not tested: a full 360-block `--mode tempo` run, an epoch the chain had put off, a change tried through the Action with a live node (CI runs the Action's live proof without a change), the dev container in Codespaces.
12. The split rule behind `--split` was checked against mainnet by arithmetic only. On a fork it was compared with `--mode tempo` for one split on one subnet, over 36 of 360 blocks.
13. Scheduled jobs are new: `watch` has succeeded on its schedule. For the nightly proof job, the proof page says of each row whether the timetable or a person started it.

## 🚀 Getting Started

### Prerequisites

Node 22.18 or newer. npm warns because Chopsticks asks for Node 24; dryfork's tests run on 22 and the Action uses 24. Python 3.10 or newer for the pytest fixture (CI tests 3.12).
No key, no account, no environment variable and no TAO.

### Installation

Nothing to install for the page, or for one question with `npx` (the line at the top). To keep it:

```sh
npm install -g dryfork                      # the command line tool
pip install dryfork                         # the pytest fixture; it runs the tool above
```

Or as a container, for the commands that answer and end:

```sh
docker run --rm ghcr.io/edycutjong/dryfork what-if --netuid 114 --set epoch_consensus=null --offline
```

To work on the code:

```sh
git clone https://github.com/edycutjong/dryfork && cd dryfork
npm ci                                      # the command line tool runs from source: node cli/src/bin.ts --help
npm test                                    # 307 tests on recorded chain data, no network
python3 -m venv .venv && . .venv/bin/activate
pip install -e '.[dev]' && npm run test:python    # 23 tests: the fixture and the network guard
```

`node cli/src/bin.ts doctor` checks the Node version, the free disk and what the public node answers.
[`llms.txt`](llms.txt) has five copy-paste recipes and the exit codes; [the guide](docs/guide.md) has every command in full.

### Ask what a change does

The first command uses the snapshot of subnet 114 that comes with the package, and reads nothing from the
chain:

```sh
npx dryfork what-if --netuid 114 --set yuma3_enabled=on --offline
```

```
Subnet 114 (bitts.io): --set yuma3_enabled=on
Epoch 9780113, which already happened. Not a forecast of the next one.

Lose (3)
  slot    3  validator          0.3711 ->    0.0448 alpha    -87.9%
  slot    1  validator          0.0242 ->    0.0027 alpha    -88.7%
  slot    4  validator          0.0062 ->    0.0015 alpha    -75.3%

Gain (2)
  slot    5  validator            6.26 ->      6.52 alpha     +4.1%
  slot    0  owner+validator    0.2802 ->    0.3410 alpha    +21.7%
  ...
  unchanged    equal to mainnet: 440 of 440 values, 174 of the 174 this epoch changed
  changed      1 of 1 real owner changes of yuma3_enabled came out equal to mainnet when repeated.
  one epoch    It works through bonds, which move one step an epoch: this is the first epoch after it, not where pay settles.

Next: 3 slots would lose more than 10%. Tell them before you send this.
```

Without `--offline` dryfork takes the subnet's newest finished epoch from a public archive node: about a minute from an empty cache,
many when the node asks us to slow down.

| Change                           | Example                             |
| -------------------------------- | ----------------------------------- |
| a setting that acts in the epoch | `--set epoch_consensus=null`        |
| the shares of two mechanisms     | `--set mechanism_split=32768,32767` |
| how the output is divided        | `--split miner=33,validator=rest`   |
| a validator that goes quiet      | `--silence 0`                       |
| stake added or taken away        | `--stake 0=+100`                    |
| weights of a validator           | `--weights weights.json`            |

**The answer travels as a link.** The page writes the question into its address, with the epoch it answered for and, if you ask for one, a slot:
[subnet 44, both mechanisms paid equally, slot 155](https://dryfork.edycu.dev/?subnet=44&change=set+mechanism_split%3D32768%2C32767&block=9787743&slot=155).
Whoever opens it sees that slot's pay before and after.

`--fail-if-loss 10%` ends with exit code 7 when a slot would lose more, and `--json` prints a [published format](schemas).
All settings, `--mode tempo`, how `--split` was checked, and offline use for more subnets: [the guide](docs/guide.md#ask-what-a-change-does).

### One change an owner really made

The owner of subnet 107 moved the shares of its two competitions (mechanisms) from 90/10 to 85/15 in block 9,759,961. We took that change out, made
it again through dryfork, and ran the epoch. One slot gained 50%, 22 lost about 5.6%, and all 30 paid slots got what mainnet paid them, to
the last digit. Mainnet's column is read from its own block, not from the fork
([`evidence/owner-case-107.json`](evidence/owner-case-107.json); `node scripts/owner-case.mjs M2` makes it again).

The same check for a change of the miners' share, on subnet 114, is in [the guide](docs/guide.md#one-change-an-owner-really-made).

### Compare two releases of the runtime

```sh
npx dryfork upgrade --netuid 114 --from v600 --to v601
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
npx dryfork prove --netuid 114 --block 9780113
npx dryfork prove --row C1      # one row of the published lists
```

Each [list](evidence) and its hash were committed before any of its own rows ran: 117 past epochs, and two lists of real changes by
subnet owners, made again on the fork: 18 of a setting and 6 of the split between mechanisms. These are the changes of 90 days
that the chain still records; it keeps the latest per owner, subnet and kind. Results are in
[`evidence/proof.jsonl`](evidence/proof.jsonl), one line per row.

- **The 24 owner changes are done.** They are on 21 subnets and 16 versions of the runtime. In 23 of them the change altered what the epoch stored, and in 14 of those it moved a slot's pay by 1% or more. All 23 came out equal to mainnet: 11 under Yuma consensus, 12 under `null`. 1 altered nothing. 3 were equal only with their block's own transactions.
- **Of the 117 epochs, 117 have run and 117 are equal to mainnet**, 19 of them only with their block's own transactions. None differs.

Nine rows needed a fix of ours before they could run; which, and why, is in [the guide](docs/guide.md#repeat-a-past-epoch-and-check-it-against-mainnet).
`dryfork replay 9780000` builds a whole past block again: 5,745 of 5,754 values were mainnet's bytes, and [the other nine are named](docs/guide.md#build-a-past-block-again).

### In CI and in pytest

A pull request that changes a subnet's settings can fail when a slot would lose too much:

```yaml
- uses: edycutjong/dryfork/action@v0
  with:
    netuid: 114
    change: --split miner=33,validator=rest
    fail-if-loss: 10
    offline: "true" # saved state of 114 or one of nine other subnets; leave it out to read the newest epoch
```

A test can have a fork of its own, with the network off:

```python
def test_owner_can_switch_consensus(dryfork_fork):
    dryfork_fork.as_("owner", "adminUtils.sudoSetEpochConsensus", 114, "Null")
    report = dryfork_fork.what_if("--set", "epoch_consensus=null")
    assert report["control"]["equal"] == report["control"]["entries"]
```

Installing the fixture, weights from a file, and what needs a live node: [the guide](docs/guide.md#in-ci-and-in-pytest).

### Use btcli and the SDK on the fork

```sh
npm install -g dryfork
dryfork up --netuid 114                    # a local node; keep it running
dryfork delegate owner                     # in another terminal: a public test key may now act for the owner
dryfork run -- btcli subnets list
dryfork run -- python my_script.py
dryfork as owner -- adminUtils.sudoSetTempo 114 360
```

Install `btcli` and the SDK as you do today. `dryfork run` gives any program a test wallet and a guard that keeps it on this fork's one address: in SDK 11.3.16 a bare `Subtensor()` goes to mainnet, and with the guard it reached no public host
([`evidence/escape.json`](evidence/escape.json)). How that was checked: [the guide](docs/guide.md#use-btcli-and-the-sdk-on-the-fork).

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
- **It does not let a program leave its fork.** `dryfork run` holds any program, in any language, and all it starts, to the fork's one
  address: with the macOS sandbox, or with a network namespace on Linux. Where the system has neither (Windows, a locked-down
  container, Ubuntu 24.04 until you allow unprivileged user namespaces), only Python's own sockets are held, and it says so before it starts. It guards the network, not your files:
  [SECURITY.md](SECURITY.md#the-guard-is-not-a-sandbox-for-hostile-code) has the limits.

[SECURITY.md](SECURITY.md) has the two rules to keep, what leaves your machine, and how to report a problem.

## 🧪 Testing & CI

```sh
npm run lint && npm run typecheck && npm test   # npm run test:coverage adds the floor CI holds
pip install -e '.[dev]' && npm run test:python
npm run build && npm run preview -w web          # serves the proof for a browser tab
```

Every push to main and every pull request goes through one [pipeline](.github/workflows/ci.yml). Nothing is released or goes live unless
everything before it passed.

| Stage          | What must pass                                                                                                                                                                                                      |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Quality     | lint, type check, the tests, with a floor under their coverage                                                                                                                                                      |
| 2. Security    | gitleaks over the whole history, `npm audit`, `pip-audit`; [CodeQL](.github/workflows/codeql.yml) runs beside it on every push                                                                                      |
| 3. Build       | the committed `dist/` is the one of this source; the packed package answers from an empty folder with the network off                                                                                               |
| 4. End to end  | the page in Chrome with the public node gone or busy, every answer the page offers, the Action (a change that must pass, one that must fail), `btcli`, the SDK and pytest, one epoch against mainnet                |
| 5. Performance | a size budget for the first screen; [Lighthouse](lighthouserc.json) on a phone for three pages                                                                                                                      |
| 6. Release     | main only: the next version from the commit messages, a tag, a [GitHub release](https://github.com/edycutjong/dryfork/releases) with the packages and their checksums, the container image; then the page goes live |

## 📁 Project Structure

| Folder      | What is in it                                                  |
| ----------- | -------------------------------------------------------------- |
| `docs`      | [the guide](docs/guide.md), the architecture map, pictures     |
| `core`      | guard, storage loader, block builder, changes, pay, comparison |
| `cli`       | the `dryfork` command and the local node                       |
| `web`       | the same core in a browser: <https://dryfork.edycu.dev/>       |
| `python`    | start-up guard for Python programs that use a fork             |
| `action`    | GitHub Action                                                  |
| `snapshots` | everything one epoch reads, in one file, with its checksum     |
| `evidence`  | the proof list, its results, and reports of real runs          |
| `schemas`   | JSON Schemas of the report, the proof rows and the snapshot    |

## 🗺️ Roadmap

- [x] One epoch repeated and compared, what-if, release comparison, replay, local node, browser page
- [x] pytest fixture, GitHub Action, scheduled release watcher
- [x] State files for ten subnets, for the page and for `--offline`
- [x] The guard for programs that are not Python (macOS and Linux)
- [x] Versions, releases and deployment by the pipeline
- [x] The command line tool on [npm](https://www.npmjs.com/package/dryfork)
- [x] The pytest fixture on [PyPI](https://pypi.org/project/dryfork/), the container image on [GitHub Packages](https://github.com/edycutjong/dryfork/pkgs/container/dryfork)

## 📽️ Demo Materials

- Live: <https://dryfork.edycu.dev/> and <https://dryfork.edycu.dev/proof/>
- Pitch deck, ten slides: <https://dryfork.edycu.dev/pitch/> (prints to PDF)
- The 12-second loop above, with its log: [`evidence/broll-run.json`](evidence/broll-run.json)

## 📄 License

MIT, see [LICENSE](LICENSE) and [NOTICE](NOTICE). To take part: [CONTRIBUTING.md](CONTRIBUTING.md).

## 🙏 Acknowledgments

The engine is [Chopsticks](https://github.com/AcalaNetwork/chopsticks) by Acala (Apache-2.0). The nearest neighbour is
subtensor's own `mainnet-clone`, which syncs the full state and is made for runtime pull requests.

**Made during the event.** All the code here was written for the 2026 Bittensor Global Hackathon; the first commit is of 23 December 2026, and there was no earlier version. Files from others in this repository: the fonts Alegreya, Alegreya Sans and Azeret Mono (OFL), copies of Bittensor's runtime v601 and v602 (Apache-2.0), and state read from the chain. Packages are listed in [`package.json`](package.json), licenses in [NOTICE](NOTICE).
