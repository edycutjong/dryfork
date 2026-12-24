# Security

Dryfork reads Bittensor's real state and lets you send calls to a copy of it. Two rules protect you. The code and its
tests enforce the parts they can; the rest is yours to keep.

## Rule 1: the real chain is only read

- Every request to a public node passes one guard, [`core/src/guard.ts`](core/src/guard.ts). It lets through a fixed
  list of read methods. Anything else, `author_submitExtrinsic` included, is refused before it leaves your machine
  ([test](core/test/guard.test.ts#L31)). A method written with other capitals or spaces is refused too.
- Nothing dryfork does signs or sends a transaction to mainnet or testnet. Calls you send go to the local fork.
- It asks a public node for at most three things at a time, waits when the node is busy, and never moves to another
  node to get around a limit.

## Rule 2: no real key belongs near a fork

**In general, a transaction signed with a real key against a fork of a chain can be valid on the real chain**: whoever
sees the signed bytes may be able to send them to mainnet. Dryfork's local node closes this by giving itself a genesis
hash of its own, so a signature made for it is refused by mainnet, and it refuses one made for mainnet
([test](cli/test/offline.test.ts#L138)). That protects a client that asks the node for its genesis hash. It does not
protect you from a tool that has mainnet's hash built in, or that signs something else than a transaction. So never
bring a key that holds anything.

- The fork uses `//Alice`, a published development key, in a wallet folder made for the run. To act as a real account,
  the local node takes the call with no signature of that account: you need no one's key.
- `dryfork up --wallet-home <dir>` writes that test wallet, named `alice`, under a folder you choose. It writes nothing and
  refuses (exit 5) when the `alice` wallet there holds anything else.
- `dryfork run` gives your program a new home folder with only the test wallet in it. Your other environment variables
  are passed on, and the program can still open any file by its full path. When the program is `btcli`, a command that
  names a wallet path, a hardware or extension signer, another network or a second endpoint is refused (exit 5).
- The pytest fixture hands you the test wallet: `dryfork_fork.wallet()`.

## The guard is not a sandbox for hostile code

`dryfork run` keeps a program, and every program it starts, on its fork's one address, because the Bittensor SDK can fall
back to public mainnet nodes. The operating system holds it ([`cli/src/fence.ts`](cli/src/fence.ts),
[test](cli/test/run.test.ts#L237)), so the language does not matter:

- **macOS**: a `sandbox-exec` profile. Of socket files, only those in your temporary folder can be reached.
- **Linux**: a network namespace of its own, made with `unshare`; it needs `ip` (iproute2) and unprivileged user namespaces. Ubuntu 24.04
  blocks those by default; `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0` allows them, for every program on that machine. The program sees
  itself as root there and has no rights beyond yours. Socket files, such as Docker's, can still be reached.
- **Anywhere else**, where the system forbids it, or with `--no-fence`: only Python's own sockets are held, and it says so for any other
  program. Python started with `-S`, `-I` or `-E` or with an empty environment, and C or Rust code inside Python, are then not covered.

It guards the network and nothing more: the program can read and write your files, and could leave something there for another program to
send. The pytest fixture runs inside your own test process, so it holds Python's sockets only. Do not use either to run code you do not trust.

## The local node

`dryfork up` listens on `127.0.0.1` only, refuses connections from web pages unless you name their origin, and never
takes port 9944, where a real local node listens. It has no password: other programs on your machine can use it.

## What leaves your machine

- To read the chain, the command line tool connects to `archive.chain.opentensor.ai` (or the `--endpoint` you give) with
  read requests, which show the node which state you ask about. With `--offline` it reads nothing from a node.
- Two commands also fetch files over HTTPS: `upgrade --from/--to` gets a runtime release from GitHub, and
  `snapshot pull --from <url>` gets a snapshot from the address you give.
- The web page sends a content security policy that allows connections to itself, that archive node and
  `raw.githubusercontent.com` (the newest nightly data).
- There is no telemetry, no account and no analytics.

## Runtimes and snapshots

A runtime from a release runs only if its SHA-256 matches the one the release names. A snapshot's state file must match
the SHA-256 in the manifest beside it. That catches damage, not a hostile source: both come from the same place, so pull
snapshots only from a source you trust.

## Reporting a problem

Please do not open a public issue for a security problem. Use **Security → Report a vulnerability** on the GitHub
repository. If that button is missing, open an issue that says only that you have a report, with no details.

Only the newest version on `main` is fixed.
