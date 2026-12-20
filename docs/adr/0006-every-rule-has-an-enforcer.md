# Every rule names the tool that enforces it

Rules live in `docs/rules/`, each with an id. A CI gate fails when a rule names no enforcer (a lint rule, a test or a CI job) that actually exists, unless the rule is marked `manual`. `AGENTS.md` holds only what tools cannot check, so agents and people are steered by failing checks rather than by prose they may not read.
