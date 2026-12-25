# dryfork

**See who gains and who loses before you change your Bittensor subnet.**

dryfork copies a subnet's real state, runs a past epoch again on the chain's own released runtime with your change in it, and lists what
each slot would have earned. Every report first runs the epoch unchanged and compares it with what mainnet stored.
Nothing is sent to the chain: no key, no account, no TAO.

[Try it in your browser, nothing to install](https://dryfork.edycu.dev/) · [The guide](https://github.com/edycutjong/dryfork/blob/main/docs/guide.md) · [Source](https://github.com/edycutjong/dryfork)

## One line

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
```

One switch, and the miners' total stays the same. This is the first epoch after the switch, not where pay settles.

This uses the saved state of subnet 114 that comes with the package. For your own subnet, change the number and drop `--offline`: it
then reads a public node, so give it a minute or more.

## Install

```sh
npm install -g dryfork
```

Node 22.18 or newer. npm warns because one dependency asks for Node 24; dryfork's tests run on 22. The download is about 18 MB, most of
it that saved state.

## What it does

| Command                                                   | What you get                                                     |
| --------------------------------------------------------- | ---------------------------------------------------------------- |
| `dryfork what-if --netuid 114 --set epoch_consensus=null` | who gains and who loses if you change a setting                  |
| `dryfork upgrade --netuid 114 --from v600 --to v601`      | the same epoch under two releases of the runtime                 |
| `dryfork prove --netuid 114 --block 9780113`              | a past epoch run again and compared with mainnet, value by value |
| `dryfork up --netuid 114`                                 | a local node on the fork, for `btcli` and the SDK                |

There is also a [GitHub Action and a pytest fixture](https://github.com/edycutjong/dryfork/blob/main/docs/guide.md#in-ci-and-in-pytest).

## Can you trust it?

Left unchanged, the fork equalled mainnet in 117 of 117 past epochs (19 of them only with their block's own transactions), and in 24 of 24
changes that owners really made (3 only with their block's transactions; 1 altered nothing). [Every row](https://dryfork.edycu.dev/proof/).

It shows what the chain would have done with that state and your change. It does not predict what miners will do next.

Never use a real wallet on a fork: a transaction signed there can be valid on the real chain.
[What it will not do](https://github.com/edycutjong/dryfork#what-it-will-not-do) · [Security](https://github.com/edycutjong/dryfork/blob/main/SECURITY.md)

MIT licensed. The engine that builds the blocks is [Chopsticks](https://github.com/AcalaNetwork/chopsticks) by Acala (Apache-2.0).
Not affiliated with the OpenTensor Foundation.
