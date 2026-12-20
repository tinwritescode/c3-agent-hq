# AGENTS.md

Rules for agents working in this repo. The full rule system (per-project AGENTS.md, `docs/rules/`) lands with the Nx migration.

## Agent skills

### Issue tracker

Issues live in GitHub Issues for `tinwritescode/c3-nest`, managed with `gh`; blocking edges use GitHub's native issue dependencies. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-role vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root, created lazily. See `docs/agents/domain.md`.
