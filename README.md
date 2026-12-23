# dryfork

Fork Bittensor onto your laptop: a subnet's real state, the chain's own runtime, one real epoch.

A subnet owner who changes a setting finds out who gains and who loses after the next epoch, on mainnet. dryfork is being
built to show it before. This repository is under construction; the part below works today.

## Repeat a past epoch and check it against mainnet

```sh
git clone https://github.com/edycutjong/dryfork && cd dryfork
npm ci
npm run prove -- --netuid 114 --block 9780113
```

dryfork forks mainnet at the block before the epoch, loads what the epoch will read, lets the chain's own runtime build
the next block, and compares every value the epoch decides for that subnet (incentive, dividends, weights, bonds,
payouts, clocks) with what mainnet stored. The counts are always printed:

```
Subnet 114, block 9780113: equal
  compared     440 of 440 values are the same bytes as on mainnet
  moved        174 of 174 values this epoch changed are the same bytes
  whole block  5842 of 5854 values the fork wrote
```

If a value differs, the block's own transactions may be the reason. dryfork then builds the block again with them, says
so in the verdict, and lists every transaction it could not apply.

`npm run dev -w web` opens the same check in a browser tab.

## What it will not do

- **It never writes to the real chain.** Requests pass one guard with a list of read methods. Everything else is refused
  on your machine, and a test covers every `author_*` call.
- **It is polite to the public node.** At most three requests at a time, one shared pause when the node asks for it, and a
  cache, so the state loaded for a block is not loaded again.
- **It is not a sandbox.** The Python package stops a Python program from connecting anywhere but its fork. A program
  that is not Python is not covered.

## Layout

| Folder   | What is in it                                      |
| -------- | -------------------------------------------------- |
| `core`   | guard, storage loader, block builder, comparison   |
| `cli`    | the `dryfork` command                              |
| `web`    | the same core in a browser                         |
| `python` | start-up guard for Python programs that use a fork |
| `action` | GitHub Action that runs a proof                    |

Node 22.18 or newer. Checks: `npm run lint`, `npm run typecheck`, `npm test`, and
`pip install -e '.[dev]' && npm run test:python`.

## Credits

The engine is [Chopsticks](https://github.com/AcalaNetwork/chopsticks) by Acala (Apache-2.0). The nearest neighbour is
subtensor's own `mainnet-clone`, which syncs the full state and is made for runtime pull requests. dryfork is MIT licensed;
see [NOTICE](NOTICE).
