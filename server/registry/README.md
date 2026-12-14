# @openanalyticsevents/cli

`oae` checks an [Open Analytics Events](https://github.com/Open-Analytics-Events/open-analytics-events#readme)
tracking plan: a directory with `plan.yaml`, its JSON Schemas and `registry.lock`. It needs Node.js 24
or later.

```sh
pnpm add -D @openanalyticsevents/cli
```

| Command                                                             | What it does                                                                  |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `oae registry lint [dir]`                                           | Checks the plan, the schemas, immutability, compatibility and PII annotations |
| `oae registry lock [dir]`                                           | Adds the hashes of newly published schemas to `registry.lock`                 |
| `oae registry diff <old-schema> <new-schema>`                       | Says which version bump a schema change requires                              |
| `oae registry slug "<name>" [--dir <dir>] [--prefix <type_prefix>]` | Shows an event name's slug and CloudEvents type                               |

`dir` defaults to `./registry`.

Exit codes: `0` success, `1` the check or command failed, `2` wrong usage.

The package is a command only: it exports nothing to import.
