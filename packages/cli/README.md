# Quackback CLI

Review feedback and documentation exports on your own computer. This is a **private preview** for Node.js 22.13 or newer. The executable is `quackback`. It has no telemetry or automatic update step.

## Try it without an account

From a Quackback checkout with Bun dependencies installed, run these commands at the repository root.

```sh
bun run cli commands --search "move my docs"
bun run cli guide import mintlify
bun run cli import inspect packages/cli/examples/feedback --human
bun run cli import inspect packages/cli/examples/docs --json
```

The first example export has two posts with 34 historical votes. The documentation example has two linked articles in `docs.json` order. Inspection reads local files and does not call Quackback or any provider.

## Inspect your export

Run `bun run cli import sources` for the full list. Each source distinguishes a local reader, a container or an export guide. Use `--from` to specify a format when detection is ambiguous. The report includes row or article counts, proposed field mappings, examples of issues, excluded data and readiness. A readable export can still need mapping or contain unsupported data.

For example, `bun run cli import inspect ./export --write-map ./mapping.json` creates a new mapping file. Edit it and repeat inspection with `--map ./mapping.json`. Keep mapping and report files private. Piped output defaults to JSON. Use `--human` to request readable text.

This first preview contains only local commands. Sign-in and transfer steps in migration guides describe the subsequent workspace workflow. No destination is contacted and no content is uploaded. `bun run cli:test` builds and tests the executable.
