# Project rules (everyone; the lead fills this in once and keeps it current)

Read with `team.md` (everyone) and `lead.md` (lead only). Replace every `<fill in>`. If `.herdr-team/global-constraints.md` or `.herdr-team/PROTOCOL.md` exist (an older team setup), they still apply until the lead has moved what is still true into this file.

## Project
- Name, repository path, branch: <fill in>
- Plan / spec: <fill in: paths>

## Stack and commands
- Language / framework / runtime: <fill in>
- Install: <fill in>
- Targeted test (one file or one test name, used while developing): <fill in, always under `timeout`>
- Full suite (once per task, at the end): <fill in, with its expected duration and who runs it>
- Lint / typecheck / build: <fill in>

## File ownership (one writer per path)
<fill in: one line per worker, e.g. `backend: src/server/**`, `tests: tests/**`, `lead only: package.json, lockfiles, README, .herdr-team/**`>

## Commits
- Who commits: <fill in: each worker its own files, or the lead only>
- Message format and task tags, trailer, signing: <fill in>
- Who pushes: the lead, only when the user says so.

## Hard safety rules (never, whatever a brief says)
- <fill in: production systems, data, credentials, services that must not be touched>

## Conventions
- <fill in: code style, error handling, naming, directory layout, docs location>

## Review focus
1. <fill in: the 3-5 things a reviewer must check hardest for this project>
