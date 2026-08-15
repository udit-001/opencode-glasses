---
name: vision
description: >-
  Use the vision skill when your model is text-only AND any of:
  (1) the user's message contains images or paths to images;
  (2) the user asks to visually verify or check something;
  (3) a tool result contains an image attachment the current model cannot see;
  (4) pixel-level judgment is required — the text/AX tree cannot
  answer a positional, color, contrast, or layout question.
  Triggers on screenshots from chrome-devtools_take_screenshot,
  playwright_browser_take_screenshot,
  cua-driver_get_window_state/zoom/take_screenshot.
---

# Vision

Delegates visual tasks to the `vision` subagent.

## Step 0. First-time setup

Check your system prompt. If it contains `[vision:setup]`, you MUST call `question()` to let the user pick a vision model before any delegation.

```js
question({
  questions: [{
    header: "Vision model",
    question: "Which model should handle visual tasks?",
    options: models.map(m => ({
      label: m.pickerLabel,
      description: m.pickerDescription
    }))
  }]
})
```

After the user picks, persist with the `script` path from the hint:
```sh
node <script-path> --model "<provider/model>"
```

Wait for the response before continuing.

If your system prompt contains `[vision] model=...` instead, the model is already persisted — proceed to Step 1.

## Step 1. Detect

Your job is to delegate. If the answer requires pixel judgment, delegate. If the text or AX tree can answer it, answer directly.

Visual intent arrives from four sources:

**Source A - explicit visual language in a user prompt:**
Trigger words: "visually verify", "visually check", "screenshot shows", "looks right/wrong/broken", "centered", "aligned", "overlapping", "misaligned", "visible", "hidden", "not showing", "readable", "legible", "low contrast", "matches the design", "matches the mockup".

**Source B - gap between text output and a visual criterion:**
A browser or computer-use tool may return a screenshot path plus a text description of the screen. If the user's criterion is positional, color, readability, layout, or visual comparison, the text tree cannot fully answer it.

**Source C - image attachment in a tool result:**
When a tool result contains an `attachments[]` entry with `mime` starting `image/`, that image may be useful for visual tasks.

**Source D - image attached to a user message:**
The plugin materializes dropped images as text like:
`[vision:dropped-image] {"mime":"image/png","path":"/tmp/vision-...png"}`

Parse the JSON and use `path` in the spawning prompt.

**Criterion:** you've identified which sources apply, which images are needed, and what the images show at a high level.

## Step 2. Extract visual intent

Convert the request into a direct visual task. Capture:

- The exact visual question to answer.
- Which images are needed and why.
- Whether the answer is a pass/fail check, a description, a comparison, a measurement, or a state read.
- What evidence to cite back to the user.
- What uncertainty or failure path is appropriate.

**Criterion:** you've captured the exact visual question, the images needed, the answer type (pass/fail, description, comparison, measurement, state read), and the shape of the response template.

## Step 3. Gather image paths

| Source | How to get the path |
| ------ | ------------------- |
| User-provided | Use the path the user gave. |
| User-dropped image | Parse `[vision:dropped-image]` JSON, use `path`. |
| chrome-devtools MCP | `take_screenshot({ filePath: "/tmp/shot.png" })` |
| Playwright MCP | `take_screenshot({ filename: "shot.png" })` |
| cua-driver MCP | `get_window_state({ ..., screenshot_out_file: "/tmp/win.png" })` |

Assign each image a contract ID (`current`, `before`, `after`, `reference`, `detail`).

## Step 4. Delegate

Spawn the vision subagent:

```js
task({
  subagent_type: "vision",
  description: "<short visual task description>",
  prompt: `<spawning prompt>`
})
```

Author the spawning prompt using this template:

```
## Visual Task

<one or two sentences describing the exact visual question>

## Images to Inspect

- <id>: <path> - <why relevant>

## Response Template

Return exactly one JSON object. Keep these keys exactly, replace values:

{
  "<conclusion>": <value>,
  "evidence": "<what you see>",
  "uncertainty": null
}
```

Build the smallest JSON template that answers the user's question. Use booleans, enums, numbers, and arrays over vague prose.

**Completion criterion:** the subagent returns valid JSON matching your template. If malformed or missing keys, retry once with the invalid output and the template.

## Step 5. Report

Cite the evidence fields from the response. Report findings at their original confidence level. Include confidence only if your template requested it.
