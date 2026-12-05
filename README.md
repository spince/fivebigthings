# Five Big Things

A daily five-question estimation game. The first two questions are multiple choice, the next two are typed estimates, and the last question is a map pin scored by distance. Scores are weighted to a 1,000-point maximum: 100, 100, 200, 300, and 300. Players can share per-question results and play unlimited free practice rounds. The first version has no accounts, cross-device score history, or paid features.

## Run locally

Use Python 3.9 or newer for local play:

```sh
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python app.py
```

Open http://localhost:8000. A completed daily round is remembered in that browser so it cannot be replayed there until the next day. This is local browser state; no score or personal information is sent to the server.

## What's included

- A date-keyed daily calendar with five scheduled questions per day from October 22, 2026 through April 19, 2027. Each round has four number estimates and a final map pin. `python tools/calendar_check.py` validates it (see [docs/engineering.md](docs/engineering.md)).
- A flat world map for the daily pin question (NASA Blue Marble imagery, rotating daily through map projections), with a scored reveal and a review of the finished round.
- `/globe`: a country trainer on a drag-to-rotate 3D Earth (globe.gl); without WebGL it falls back to the flat map, then coordinate entry.
- `/junior`: a kid-friendly round with helpers; country pins score by border.
- Practice rounds (currently one fixed set of five), score explanations, distance-based map scoring, and share/copy score actions.
- An installable PWA: service worker, manifest, and an offline page.
- A lightweight Flask app with no database or account data. Static files are read into memory at startup, which also makes them available to Fastly Compute's Python runtime.

The calendar is stored in `data/question-calendar.json` and bundled with the app. It is kept out of `static/` on purpose: everything there is publicly downloadable, and the calendar holds future rounds with their answers. Numeric estimates include an explanatory note; some geographic and historical measurements vary by source or definition.

The `/globe` renderer is pinned to globe.gl 2.46.2 on jsDelivr (the daily page does not load it), and map imagery is loaded from NASA's Blue Marble collection; fonts come from Google Fonts. No map API key or paid map account is needed. Before launch, bundle these assets locally so the game does not depend on third-party delivery.

## Tests

```sh
pip install -r requirements.txt -r requirements-dev.txt
python -m pytest -q
for f in tests/js/*.test.mjs; do node --test "$f"; done
```

Node is required for the JavaScript tests and for the calendar checker's tests. CI runs all of these on every PR.

## Plans & design docs

The backlog, the iOS/native plan, the /junior + /globe spec, the corporate
training framework, and the Faces design note live in [`plans/`](plans/).

## Fastly Compute deployment

This project includes a Fastly Compute Python entry point. Fastly's Python SDK builds Flask into WebAssembly and is currently beta; it needs Python 3.12+ and `uv`. The local app supports Python 3.9+, but the Compute build does not. [Fastly's Python guide](https://www.fastly.com/documentation/guides/compute/developer-guides/python/)

Before deploying, make sure Compute is enabled for the Fastly account. The CLI will reject service creation when the account plan does not include Compute; product enablement or purchase is managed in the Fastly control panel. Review any displayed trial or billing terms before enabling it. [Fastly product purchases and trials](https://www.fastly.com/documentation/guides/organizations-and-accounts/billing/managing-product-purchases-and-trials/)

After installing Python 3.12+, `uv`, and the Fastly CLI, authenticate with a rotated Fastly API token, then:

```sh
uv sync
fastly compute build
fastly compute serve
fastly compute deploy
```

The first deploy creates a Fastly Compute service. Use the service's generated Fastly hostname to review the app, then attach `fivebigthings.app` and provision TLS in Fastly. Only after Fastly confirms the domain and TLS are ready should GoDaddy DNS be pointed at Fastly's provided records. [Fastly Compute setup](https://www.fastly.com/documentation/guides/compute/getting-started-with-compute/)

The round and practice APIs return `Cache-Control: no-store`; daily question selection uses the Compute runtime's current date and the published calendar. Scores exist only in each player's browser and can be shared manually. There is no account-based persistence or payment integration in this version.
