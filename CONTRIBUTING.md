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
- A number in the documentation has a file behind it, in `evidence/`.
- Never put a real key, wallet or mnemonic in an issue, a test or a commit. See [SECURITY.md](SECURITY.md).

By contributing you agree that your work is released under the [MIT license](LICENSE), and you follow the
[code of conduct](CODE_OF_CONDUCT.md).
