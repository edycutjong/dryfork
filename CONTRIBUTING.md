# Contributing

```sh
npm ci
npm run lint && npm run typecheck && npm test
pip install -e '.[dev]' && npm run test:python
```

- Tests run on recorded chain data with no network. Keep it so: a new read goes into a recorded case.
- The read list in `core/src/guard.ts` is the safety line. A change to it needs a test and a reason.
- `dist/` is in the repository so that `npx` works without a build. After a change to `cli/` or `core/`, run
  `node scripts/bundle.mjs` and commit the result. CI fails when it is stale.
- The first word of a commit decides the next release. Nobody writes a version by hand.

  | Commit                                                        | Release                          |
  | ------------------------------------------------------------- | -------------------------------- |
  | `fix: ...`, `perf: ...`                                       | patch, 0.1.0 to 0.1.1            |
  | `feat: ...`                                                   | minor, 0.1.1 to 0.2.0            |
  | `feat!: ...`, or a line `BREAKING CHANGE: ...`                | major, 0.2.0 to 1.0.0            |
  | `docs:`, `chore:`, `test:`, `refactor:`, `ci:`, anything else | none; the page is still deployed |

- A number in the documentation has a file behind it, in `evidence/`.
- Never put a real key, wallet or mnemonic in an issue, a test or a commit. See [SECURITY.md](SECURITY.md).

By contributing you agree that your work is released under the [MIT license](LICENSE), and you follow the
[code of conduct](CODE_OF_CONDUCT.md).
