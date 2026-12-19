> **v1.6.6:** Compatibility cleanup for Lumiverse's restricted Spindle event API. Removes the obsolete backend tag-interception subscription; canonical message events and direct tracker commits continue to maintain tracker history. Frontend tracker rendering and secondary generation are unchanged.

> **v1.6.5:** Secondary-only generation can include active RP character cards and persona context, independently configurable and enabled by default. Confirmed scene events override static reference facts; prior trackers remain continuity references. World Info and Group Context Manager integration are not included.

> **v1.5.5:** When Action Resolver and SimTracker both attach controls to the same message, their buttons now share a right-aligned, wrapping row (Resolve Actions first). Each extension remains independent, and a lone button keeps its existing alignment. No tracker or resolver generation behavior has changed.

> **v1.5.4:** SimTracker now has a dedicated **Tracker** drawer tab (activity icon). Configuration falls back to Extensions settings on hosts without drawer registration. With secondary generation enabled, a configurable Generate/Regenerate Tracker button appears on the latest assistant message, even when newer user messages exist. It uses the same secondary LLM settings and safe replacement path as the existing manual controls. Disable **Show manual tracker button in chat** and save settings to hide it. Tracker cards and their configured positions are unchanged.

> **Customized build (v1.5.3):** Enabling Secondary LLM Generation now makes it **secondary-only**. The main RP model is instructed to write only narrative; the secondary LLM generates the tracker after every successfully completed assistant reply. If an older RP prompt still causes the main model to emit a tracker, the extension discards it and replaces it from the secondary LLM. If the secondary call fails, no malformed tracker is appended. For strict one-full-secondary-call-per-reply operation, keep optional TypeSafe Quick Appends disabled. Turning secondary generation off restores primary tracker generation.

> **v1.5.3:** Automatic tracker generation now ignores impersonation, failed generations, and events without a valid assistant message ID. Manual tracker actions are unchanged.

# Silly Sim Tracker

A Lumiverse extension that renders visually rich tracker cards from structured data embedded in character messages. Built for dating sims, RPGs, slice-of-life roleplay, or any scenario where you want to track character stats, relationships, biology, and story progression at a glance.

This is a forked version of Sim-Tracker. Credit for the original and idea go to: prolix-oc
Original Sim-Tracker: https://github.com/prolix-oc/Lumiverse-SimTracker

## Installation

1. **Copy the repo URL**: `https://github.com/smeikle82/Lumiverse-SimTracker`
2. **Open Lumiverse → Extensions** (puzzle-piece icon).
3. **Click Install**, paste the URL, and confirm.
4. The extension appears in your installed list, and a configuration panel is available in the **Tracker** drawer tab (Extensions settings fallback).

## Features

### Core
- **Dynamic tracker cards** rendered from tracker data emitted by the LLM in each turn.
- **Multi-character support** — display stats for several characters per message, with tabbed and non-tabbed layouts.
- **Real-time rendering** — cards update as new messages stream in.
- **Flexible data shapes** — both JSON and YAML are accepted; the parser normalizes both into the canonical character-array form.

### Customization
- **Multiple built-in templates** — Bento Style, Pulse Thread, Dating Sim (multiple positions/layouts), Omni-Tracker RPG Edition, Tactical HUD, and more.
- **Custom fields** — define your own data fields and the system prompt automatically describes them to the LLM.
- **Card color customization** — per-character background colors with automatic dark variants.
- **Optional thought bubbles** — toggle the per-character `internal_thought` display.
- **Inline data hiding** — keep the visual cards while stripping the raw tracker tag from chat display.

### Wire format
The canonical format is an **XML tag** in the assistant's reply:

```xml
<tracker type="sim">
{
  "worldData": { "current_date": "2025-08-10", "current_time": "14:30" },
  "characters": [
    { "name": "Alice", "ap": 75, "dp": 60, "tp": 80, "cp": 20 }
  ]
}
</tracker>
```

The `type` attribute matches your configured code-block identifier (default: `sim`). YAML is accepted inside the tag as well as JSON. The backend tolerates and migrates older formats (legacy flat maps like `{ "Alice": { ... } }` and hidden-div wrappers) automatically.

### Secondary LLM context

Under **Secondary LLM Generation**, enable or disable **Include Character Context** and **Include Persona Context** separately. Both are on by default. Grant the new `characters` and `personas` permissions when Lumiverse requests them.

- Solo chats include the RP character; group chats include unmuted member cards (duplicate IDs removed). Each card contributes its name, description and personality only. Scenario fields are omitted from secondary tracker context to avoid alternate-scenario and roleplay-writing directives; the primary RP prompt is unaffected. Cards named Narrator or explicitly tagged Utility/Narrator are excluded. Known `{{char}}` and confirmed `{{user}}` identity references are resolved without expanding arbitrary macros.
- Persona information prefers the host-bound generation persona ID captured through the existing interceptor. If that binding is unavailable, a request-time snapshot of the selected persona can supply the active reference only when the host confirms the target chat and the closest preceding user message matches its ID or name. The selection is never read when the queued job executes. Otherwise, an explicitly attributed preceding user message supplies historical reference only; the preset’s `{{user}}` is not guessed. A Narrator persona is non-playable. Unavailable sources are omitted with a backend warning.
- Confirmed current-scene facts take precedence over both cards and tracker snapshots; static facts supplement rather than reset narrative progression. The secondary request places preset and raw-output instructions in the system message, with prior trackers, supplemental card references, and recent narrative (in that order) in a separate user message. The closing instruction reconciles prior tracker values against established evidence and preserves supported unchanged values, allowing evidence-based corrections and initialization in accordance with the selected preset.
- Automatic and manual generation end conversation and historical tracker context at the target reply. Stale queued swipe jobs and replies changed during tracking are skipped or rejected rather than overwriting a different swipe. On hosts exposing the target swipe ID, navigation away from a generated variant also skips automatic tracking; use Run Tracker on the desired variant.
- No additional LLM calls, entire lorebooks, World Info, summary dependency or token budget are introduced. Secondary request logs include card counts, supplemental and total prompt character counts, and provider-reported input tokens if available.
- Optional TypeSafe fast lanes continue to skip the full secondary LLM when their existing gate or quick append handles a turn; card context is only supplied to the full secondary LLM.

### Slash commands
- `/sst-add` — insert a tracker tag into the latest assistant message.
- `/sst-convert` — convert any tracker block in the current chat to the canonical XML-tag form.
- `/sst-regen` — re-generate the tracker block on the latest message via the secondary LLM.

### Macros
- `{{sim_tracker}}` — expands to the active preset's system prompt at send time.
- `{{last_sim_stats}}` — expands to a compact Markdown list of the most recent tracker state (the parseable payload remains available internally through the backend side-channel).

### Templates & positioning
Templates can declare their preferred mount position with an HTML comment at the top:

```html
<!-- POSITION: LEFT -->
```

Recognized values:
- `TOP` — above the message body.
- `BOTTOM` — below the message body (default).
- `LEFT` — fixed left sidebar.
- `RIGHT` — fixed right sidebar.

If a template doesn't declare a position, the position from the settings panel is used. Side-mounted templates render in a vertically-centered container that adapts to viewport size.

### Handlebars + DOM helpers
Templates are Handlebars. Built-in helpers cover comparison, math, string formatting, color manipulation, and **DOM measurement** (so a template can size itself to viewport or sidebar width). See `docs/template-guide-handlebars-helpers.md` and `docs/template-guide-dom-helpers.md`.

### Inline template packs
"Packs" are lightweight inline-display bundles applied globally on top of the active template — useful for one-off message decorations independent of the main tracker. Importable as JSON. See `docs/template-guide-inline-packs.md`.

## Data structure

### Modern (recommended)
```json
{
  "worldData": {
    "current_date": "2025-08-10",
    "current_time": "14:30"
  },
  "characters": [
    { "name": "Alice", "ap": 75, "dp": 60, "tp": 80, "cp": 20 }
  ]
}
```

### YAML (equivalent)
```yaml
worldData:
  current_date: "2025-08-10"
  current_time: "14:30"
characters:
  - name: "Alice"
    ap: 75
    dp: 60
    tp: 80
    cp: 20
```

### Legacy flat-map (still parsed)
```json
{
  "current_date": "2025-08-10",
  "current_time": "14:30",
  "Alice": { "ap": 75, "dp": 60, "tp": 80, "cp": 20 }
}
```
Legacy data is auto-normalized to the modern shape on parse. Use `/sst-convert` to rewrite chat history in place.

## Configuration

Settings live in the **Tracker** drawer tab in the left navigation rail (or the Extensions settings panel on older hosts):

1. **Template** — pick from the bundled presets or any imported user preset.
2. **Tracker tag** — name of the XML tag the parser looks for (default `tracker`).
3. **Identifier** — value of the `type` attribute / code-block fence (default `sim`).
4. **Preferred format** — JSON or YAML (parser accepts both regardless).
5. **Default card color** — base background color for cards; per-character `bg` overrides.
6. **Thought bubbles** — show/hide `internal_thought`.
7. **Hide raw tracker blocks** — strip the source tag from chat display.
8. **Custom fields** — declare additional fields surfaced to the LLM in the system prompt.
9. **System prompt** — the preset's prompt (editable per-template).
10. **Inline template packs** — import / enable per-pack global decorations.

### Built-in templates

| Preset | Style | Position |
|---|---|---|
| Bento Style Tracker (default) | Card grid | Bottom |
| Dating Sim Tracker (variants) | Card / sidebar | Top / Bottom / Left / Right / Tabbed |
| Pulse Thread Tracker | Compact narrative panel with fertility/biology gauges | Bottom |
| Narrative Weave SimTracker | Relationship and structured plot-momentum tracker | Bottom |
| Omni-Tracker: RPG Edition | RPG-style stat sidebar | Right (sidebar, tabbed) |
| Tactical Combat HUD | HUD-style combat panel | Right (sidebar, tabbed) |
| Wide Style Tracker | Wide card | Bottom |
| Disposition Tracker | Disposition-focused sidebar | Right (sidebar, tabbed) |
| Message Replacement (Macro) | Inline replacement via `{{sim_tracker_positioned}}` macro in the message | Inline |

Additional presets are seeded into Lumiverse storage on first install and appear in the template dropdown alongside built-ins.

## Preset import / export

The settings panel exposes:

- **Export Preset** — bundles the current template HTML, prompt, custom fields, and settings into a JSON file you can share.
- **Import Preset** — loads a preset JSON, saves it as a user preset, and selects it.
- **Import Inline Pack** — installs an inline-display pack from JSON.

User-imported presets live alongside built-ins in the template dropdown and persist via Spindle storage.

## Authoring custom templates

The `template-helper.js` script extracts/assembles template bundles for development:

```bash
# Extract a bundled template into editable parts
node template-helper.js extract tracker-card-templates/pulse-thread-tracker.json

# Edit extracted/pulse-thread-tracker/{template.html,prompt.md,fields.json,settings.json}

# Reassemble back into a single JSON
node template-helper.js assemble extracted/pulse-thread-tracker/assemble-config.json \
  --out tracker-card-templates/pulse-thread-tracker.json
```

See the guides in `docs/`:
- `template-guide-handlebars-helpers.md` — every Handlebars helper available.
- `template-guide-dom-helpers.md` — viewport/sidebar measurement helpers.
- `template-guide-positioned-cards.md` — top/bottom/macro-positioned card templates.
- `template-guide-non-tabbed-sidebar.md` — single-character sidebar templates.
- `template-guide-tabbed-sidebar.md` — multi-character tabbed sidebar templates.
- `template-guide-inline-packs.md` — inline-display packs.

## Build

This repo ships pre-built `dist/backend.js` and `dist/frontend.js`. To rebuild:

```bash
bun install
bun run build
```

See `AGENTS.md` for the full development reference.
