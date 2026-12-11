# Global constraints (the lead fills this in once per project; every brief and every review inherits it)

## Stack and commands
- Language / framework / runtime: <fill in>
- Install: <fill in>
- Targeted test (one file or one test name, used while developing): <fill in, always under `timeout`>
- Full suite (once per task, at the end): <fill in, with its expected duration>
- Lint / typecheck / build: <fill in>

## Commits
- Branch: <fill in>. Message format and task tags: <fill in>.
- Trailer(s) and signing: <fill in: e.g. a co-author trailer, signed commits; never bypass signing or hooks>
- Who pushes: the lead, only when the user says so. Workers never push.

## Hard safety rules (never, whatever the brief says)
- <fill in: production systems, data, credentials, services that must not be touched>
- Real herdr sessions (the user's own, including the one this team runs in) are never touched by tests or scripts: unset `HERDR_SESSION HERDR_SOCKET_PATH HERDR_PANE_ID HERDR_TAB_ID HERDR_WORKSPACE_ID HERDR_ENV`, pass an explicit `--session <throwaway>`, clean up only your own throwaway session.
- Secrets: never printed, logged, committed or copied into a report; refer to them by file:line.

## Conventions
- <fill in: code style, error handling, naming, directory layout, docs location>

## Review focus
1. <fill in: the 3-5 things a reviewer must check hardest for this project>
