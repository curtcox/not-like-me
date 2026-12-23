# Repository guidance

- Read [the design](docs/design.md) before changing the scoring or summary format. Track work in [TASKS.md](TASKS.md) using [Tasklines](https://github.com/curtcox/todo/blob/main/docs/formats/tasklines.md).
- Keep the core pure and portable across Node, browsers, and Cloudflare Workers. Time and history come from the caller. Preserve zero runtime dependencies.
- Preserve the advisory contract. The result can only add verification, and callers must treat errors as `unusual`.
- Keep the summary bounded and use only made-up data in examples and tests. Treat changes to scoring defaults or the summary schema as user-facing changes and document them.
- Run `npm ci` and `npm test` before completing changes. Keep the package private and do not publish it to npm.
