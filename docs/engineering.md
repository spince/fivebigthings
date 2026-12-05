# Engineering workflow

How changes ship for fivebigthings.app. The rule is simple: **nothing lands
on `main` without a pull request and green checks**, and every merge to
`main` is what staging runs.

## The flow

1. Branch from `main`, open a PR. (Muse assigns Spencer to every PR.)
2. CI runs on the PR (`.github/workflows/ci.yml`):
   - **tests** — pytest route/API/calendar tests + `node --check` on all JS,
     then `tools/calendar_check.py` validates `data/question-calendar.json`.
   - **prek** — the hooks in `.pre-commit-config.yaml` (hygiene + ruff),
     the same checks you can run locally.
3. Merge when green. Merging triggers **Deploy to staging**
   (`.github/workflows/deploy-staging.yml`), bound to the GitHub
   **staging** environment.
4. Production is manual: run **Deploy to production**
   (`.github/workflows/deploy-production.yml`) from the Actions tab. The
   **production** environment requires a human approval (see below), and the
   deploy uses the `service_id` committed in `fastly.toml`.

Local checks before pushing:

```sh
pip install -r requirements.txt -r requirements-dev.txt prek
prek run --all-files
python -m pytest -q
```

(`.pre-commit-config.yaml` is read by both prek and the original pre-commit;
use whichever you have.)

## One-time GitHub settings (repo admin — do these once)

These live in GitHub settings, not in code, so they are set by hand:

### 1. Require PRs on `main` — Settings > Branches > Add rule for `main`
- ✅ Require a pull request before merging
- ✅ Require status checks to pass: **tests** and **prek** (from the CI workflow)
- ✅ Require branches to be up to date before merging
- ✅ Do not allow force pushes / deletions
- (Optional, recommended) Require approvals: 1 — with a single-maintainer
  repo this mainly guards against accidental self-merges.

Do this **after** the CI workflow has run once, so the check names exist to select.

### 2. Environments — Settings > Environments
- **staging**
  - Variable: `FASTLY_STAGING_SERVICE_ID` = the staging Compute service id
  - Secret: `FASTLY_API_TOKEN` = a Fastly token that can deploy
  - No approval needed — merges to main deploy here automatically.
  - Create the staging service once by hand (duplicate the production
    service in Fastly, or `fastly compute deploy` against a new service),
    and attach a staging domain such as `staging.fivebigthings.app`.
- **production**
  - Secret: `FASTLY_API_TOKEN`
  - ✅ Required reviewers: Spencer — this is the approval gate on the
    manual production deploy workflow.

Until the staging variable/secret exist, the staging workflow runs on every
merge, reports what is missing, and skips the deploy (green), so turning
staging on later is just filling in those two values.

## Authoring the question calendar (MB-071)

`tools/calendar_check.py` is the gate for `data/question-calendar.json`. Run
it before opening a calendar PR; CI runs the same command and fails on errors.

```sh
python tools/calendar_check.py                      # validate
python tools/calendar_check.py --strict             # warnings fail too
python tools/calendar_check.py preview 2027-04-20   # a round as players see it: answers + choice cards
python tools/calendar_check.py preview 2027-04-20 2027-04-26
```

**Errors** (fail CI): a date key not written YYYY-MM-DD; a missing or out-of-order day; a day without exactly
five questions in the order number, number, number, number, map; missing or
empty fields; an id that is not `<key date + 1 day>-<slot>` (the one-day
offset is historic and kept because results cite ids — a wrong id usually
means a pasted question); duplicate ids or prompts; a number answer that is
not a positive number or cannot produce four distinct MB-006 choice cards (slots 1–2, the ones shown as cards); a map
answer that is not `{lat, lng}` in range, or a map unit other than `km`.

**Warnings** (printed, fail only with `--strict`): near-duplicate prompts
(same question, different wording); an explanation that never states the
answer; an answer that plays below 1 after unit conversion; two pins
within 1 km of each other.

Choice cards and unit conversion are not re-implemented in Python: the
checker runs each question through `static/engine.js` with node
(`tools/engine_eval.cjs`), the same `imperializeQuestion()` and
`defaultChoices()` the daily client uses. Change the engine and the checker
and preview follow automatically. Node is required (CI already has it).
