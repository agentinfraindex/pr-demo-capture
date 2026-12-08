---
name: pr-demo-capture
description: Record a local UI change for a pull request with a commit-stamped video, redaction report, and PR-ready Markdown.
---

# Capture a PR demo

Use this for a browser-visible change that a reviewer can verify by watching a short interaction. Use a local development app with disposable data. Never record production credentials, disable redaction, or attach media before review.

1. Identify the changed control, the visible success state, and the error state a reviewer should see. Adapt the [example steps](examples/steps.example.json) to the PR. Give each scenario its own initial navigation, a short caption, and a precise `expectText` or `expectStatus`. Use `kind: "error"` for an intended failure such as a missing route. Assert the actual expected status.
2. Mask sensitive controls and any opaque visual surface using `redact.selectors`. Add domain-specific text patterns if needed. Keep labels and branch overrides suitable for display. The [schema](schema/steps.schema.json) lists supported actions.
3. From the recorder checkout, verify the environment and the built-in masking fixture.

   ```sh
   npm install
   npx playwright install chromium
   node bin/capture.mjs check
   node bin/capture.mjs redact-test
   ```

4. Run the installed CLI from the app checkout so the server command and Git stamp refer to that checkout. For an app with an `npm run dev` script listening on port 4321, use:

   ```sh
   capture run steps.json --serve "npm run dev" --wait-url http://localhost:4321 --out capture-out
   ```

   For an already running app, omit `serve` from the JSON and run:

   ```sh
   capture run steps.json --url http://localhost:4321 --repo . --out capture-out
   ```

   When running directly from this tool's source, substitute `node bin/capture.mjs` from the tool checkout and pass `--repo` pointing to the app checkout. Start the app in its own checkout or supply an appropriate serve command.
5. On exit 2, inspect the failed action index and last navigation status in `report.json`. On exit 3, locate the pattern and element in `redaction-report.json`, add an element mask or replace the fixture data, and record again. A leak finding still matters after an emergency blur. Never use `--no-redact-fail` to qualify media for attachment.
6. Watch the full MP4 and GIF, including the first frame, transitions, overlays, and error path. Verify the SHA and branch against the PR. After review and authorization to share, paste `pr-snippet.md`, attach the reviewed GIF or MP4, and replace the placeholder with the attachment URL.
