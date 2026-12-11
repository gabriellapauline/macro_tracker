# macro_tracker

## Security

Model inputs and outputs are untrusted: sanitize, escape and cap them. Read `docs/security.md` before adding anything that reads a web page, photo, file or model output, or shows text to a User.

## Agent skills

### Issue tracker

Issues are tracked in GitHub Issues on gabriellapauline/macro_tracker, through the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Uses the five default triage labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
