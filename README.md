# pr-demo-capture

![pr-demo-capture demo](docs/demo.gif)

Recorded by `capture run` on a real docs-site PR: commit stamp, happy and error paths, fake secrets blurred.

Record a pull-request demo from a JSON steps file. Each scenario opens a fresh Chromium context, exercises the UI, checks the result, and produces a clip stamped with the source revision. A single command turns the clips into a captioned MP4, a GIF, and Markdown for the PR. Any coding agent, editor integration, or shell script can drive the same CLI.

## Quickstart

Install Node 20 or later and system ffmpeg, including ffprobe. From a clone of the repository, run:

```sh
npm install
npx playwright install chromium
node bin/capture.mjs check
npm run example
```

Open `capture-out/demo.mp4`. The example starts a local review queue, approves a change, visits a missing review, checks the HTTP 404, and returns to the queue. A CSS selector hides the review group. The server stops when capture finishes.

Run `npm test` for the pattern, browser, and media tests. Run `node bin/capture.mjs redact-test` for a standalone redaction check with synthetic inputs.

## CLI

The package exposes the executable `capture`. Use `node bin/capture.mjs` in its place when working from source.

```sh
capture run steps.json --url http://localhost:4321
capture run steps.json --serve "npm run dev" --wait-url http://localhost:4321
capture run steps.json --repo . --out capture-out --sha a1b2c3d4 --branch feature/review
capture still http://localhost:4321 --out preview.png
capture check
capture redact-test
capture --help
```

CLI options override their corresponding JSON settings. Omit `serve` when recording an already-running app. The serve command runs in the current working directory through the shell. Use trusted commands and steps files. Readiness accepts an HTTP response below 400 and times out after 30 seconds. The recorder discards server stdout and stderr.

`--repo` selects the Git checkout for revision detection and defaults to the current directory. The stamp uses up to eight SHA characters and the branch name. A detached checkout displays `detached`. A checkout without a commit displays `uncommitted`. The full detected or supplied revision goes in the report and snippet.

Playwright installs its matching browser and video recorder with `npx playwright install chromium`. On Linux, use `npx playwright install chromium --with-deps` if browser libraries are missing. Set `CAPTURE_CHROMIUM` to a compatible Chromium executable to override the browser choice. The Playwright recorder and the system ffmpeg tools are both required for video.

## Writing steps

The [JSON Schema](schema/steps.schema.json) describes the file format. The [working example](examples/steps.example.json) contains both scenario kinds.

```json
{
  "name": "Missing review",
  "baseUrl": "http://localhost:4321",
  "viewport": { "width": 960, "height": 540 },
  "trimStart": 0.3,
  "redact": { "selectors": [".review-group"] },
  "scenarios": [{
    "id": "missing",
    "title": "Open a missing review",
    "kind": "error",
    "caption": "Follow an expired review link",
    "steps": [
      { "goto": "/reviews/missing" },
      { "expectStatus": 404 },
      { "expectText": "This review could not be found." },
      { "wait": 700 }
    ]
  }]
}
```

| Configuration | Meaning |
| --- | --- |
| `name`, `scenarios` | Title-card text and an ordered, nonempty array of scenarios. |
| `baseUrl` | HTTP(S) base for relative navigations. Supply here or via the CLI. |
| `serve`, `waitUrl` | Optional shell command and readiness URL. Also accepts `"serve": {"command": "npm run dev", "waitUrl": "http://localhost:4321"}`. Readiness defaults to the base URL. |
| `viewport` | Width and height in CSS pixels. Defaults to 1280 × 720. Encoded dimensions round down to even numbers. |
| `trimStart` | Seconds removed from the start of each clip. Defaults to 0.3 and accepts 0–10. This is a fixed trim for initial loading frames. |
| `redact.selectors` | CSS selectors for elements that should stay masked, including visual surfaces with sensitive content. |
| `redact.patterns` | Extra objects such as `{"name":"review-id","regex":"REV-[0-9]+"}`. Use JavaScript regex source without delimiters. Names appear in reports. |
| `redact.inject` | Test-only array of `{text, selector, position}`. Inserts synthetic text using `textContent` on document load. The selector defaults to `body`, and position accepts `append` (default) or `prepend`. |

Each scenario needs a unique filename-safe `id`, a `title`, a `kind` of `happy` or `error`, and a nonempty `steps` array. The ID `demo` is reserved. An optional scenario `caption` is visible from the beginning. Each step has one action.

| Step | Behavior |
| --- | --- |
| `{"goto":"/route"}` | Navigate to a relative or absolute HTTP(S) URL. HTTP 4xx and 5xx can be recorded. |
| `{"click":"text=Approve change"}`, `{"hover":"button"}` | Act on a Playwright locator. Clicks get a brief visible ring. |
| `{"fill":{"selector":"#search","value":"review"}}` | Fill a form control. Use synthetic values. |
| `{"press":"Enter"}` | Send a Playwright keyboard key or chord to the focused element. |
| `{"wait":500}`, `{"scroll":400}` | Hold for milliseconds or scroll vertically by CSS pixels. Negative scroll moves up. |
| `{"caption":"Review approved"}` | Replace the bottom caption from this point until the next caption or clip end. |
| `{"expectText":"Approved"}` | Wait up to five seconds for a substring in the main document's rendered body text. |
| `{"expectStatus":404}` | Check the most recent main-frame navigation response. An assertion failure ends this scenario in either scenario kind. |

## Redaction and review

The recorder installs an init script before application scripts in each new document. On DOM mutations and before paint, it checks adjacent inline text as one run, including text split across markup and open shadow roots. It wraps the matching text in marked spans. Each mask hides the original content and paints a rounded grey pill with an 8 px blur in its place, preserving layout. Password fields, sensitive field names, IDs and autocomplete hints, matching field values, matching title/alt/placeholder/value attributes, and configured selectors also receive element masks. The pill hides field values, placeholders, and carets. Text remains available to page scripts. Wrapping text or hiding an element can affect UI behavior.

Built-in patterns cover OpenAI- and Anthropic-style keys, GitHub tokens, AWS access key IDs, Slack and Stripe tokens, Google API keys, JWTs, Bearer credentials, email addresses, private and loopback IPv4 addresses, long hex/base64-like strings of 32 or more characters, and secret/token/password/API-key/passwd assignments. Assignment values match inside single or double quotes from six characters onward. An unquoted value needs at least eight characters and a digit, one of `_-+/=.`, or mixed case beyond an initial capital. Labels such as `password: required` stay visible. Long identifiers can match. Use selectors for short, unusual, or application-specific secrets. Use public-safe text for titles, captions, scenario IDs, branch names, and custom pattern names.

After each step and at scenario end, the scanner checks the same inline runs with the same patterns. It reports a leak and applies an emergency mask only when part of a match is still exposed at scan time. The finding contains only the pattern name, structural element selector, and length. Counts measure masked occurrences, so revisiting a page can count the same content twice. `capture still` also uses Playwright screenshot masks. The reel's three PNGs come from its processed video frames.

**A zero-leak report is a DOM check. Review the pixels before sharing.** Canvas, raster images, video, CSS-generated content, closed shadow roots, cross-origin iframe contents, PDFs, and native UI are outside reliable inspection. Place an explicit selector on the entire host element or use synthetic content. Browser painting, scripted changes, and animation timing can expose content outside a check. An emergency mask cannot repair an earlier frame. Never record production credentials.

## Output and exit codes

| Artifact | Contents |
| --- | --- |
| `demo.mp4`, `<scenario-id>.mp4` | Silent, 30 fps H.264/yuv420p clips and a faststart reel with a one-second opening title card. |
| `demo.gif` | Palette-optimized reel, initially 960 px wide at 12 fps. Oversize GIFs are retried at lower widths and frame rates to fit 8 MB. |
| `stills/1.png` through `stills/3.png` | Title and two representative frames. |
| `report.json` | Revision, scenario results, step actions and timing in seconds, last navigation status, console error events, and failed requests including HTTP errors. |
| `redaction-report.json` | Mask counts by scenario and pattern, emergency findings, and run totals. |
| `pr-snippet.md` | PR Markdown with a GIF placeholder, scenario table, redaction summary, and commit SHA. |

Reports omit console message bodies, raw step arguments, URL paths, queries, and fragments. Request diagnostics retain the scrubbed origin and status. Generated files default to `capture-out/`. Use a separate output directory for each reel you want to keep. Raw recordings and overlay images are temporary and cleaned up on normal completion and handled failures.

| Exit | Meaning |
| ---: | --- |
| 0 | Run completed and expectations passed. |
| 1 | Usage, configuration, action, or runtime error. |
| 2 | A scenario expectation failed. The reel and reports are available for review. |
| 3 | A leak was detected. Inspect the redaction report, improve the inputs or masks, and record again. This takes precedence over scenario failures. |

`--no-redact-fail` suppresses only the leak exit code for diagnostics. All masking, findings, and scenario failure codes remain active. Inspect the full reel and GIF before attaching either. Paste the snippet in the PR, drag the reviewed media into the comment, and replace the relative GIF link with the uploaded attachment URL.

## Media design

Playwright renders the title card, stamp, and captions as PNGs on a separate page. The stamp and captions have transparent backgrounds. ffmpeg composites them with its `overlay` filter and enables each caption with `between(t,start,end)` after adjusting for trim. This works with ffmpeg builds that lack FreeType, `drawtext`, and `subtitles`. The build needs PNG support, `overlay`, `libx264`, and GIF palette filters.

## Roadmap

- Optional GitHub PR attachment upload.
- An MCP server for agents that use tools through MCP.
- Additional GIF controls and WebM export.
- Optional audio narration.

MIT licensed. See [LICENSE](LICENSE).
