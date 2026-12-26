# <img src="public/favicon.png" height="28" valign="middle" alt="CoursebookMD icon"> CoursebookMD

**A living coursebook for teaching with Markdown.**

Write your course as one connected coursebook built from Markdown chapters. Students read the same material you teach from, and the same source can be published as HTML or PDF.

![CoursebookMD with its chapter navigation, live preview, and Markdown editor showing the Rich Content chapter](docs/assets/app-screenshot.png)

## Why

Course material tends to fragment across slides, lecture notes, handouts, example files, and course websites. The same ideas end up duplicated in several places, and keeping everything aligned becomes work of its own.

CoursebookMD starts from a different premise: the **coursebook is the primary source**. It is what you write, what students read, and what you return to while teaching. Presentation and publishing are views of that same material rather than separate artifacts to maintain.

A class does not need to follow the coursebook from top to bottom. You can jump between sections, run a demonstration, stop for an activity, answer a question, or follow a discussion. **The coursebook defines the territory; your teaching plan determines how you traverse it.**

Presentation mode therefore does not turn the coursebook into a slide deck. When useful, it simply opens part of the same coursebook in a projector-friendly second window.

Because reading, teaching, and publishing all use the same source, the coursebook can evolve without maintaining separate versions of the same material.

## One source, four uses

1. **Write** — author connected Markdown chapters with prose, code, math, diagrams, and indexed terms.
2. **Read** — give students the same coursebook to explore as their course reading and reference.
3. **Teach** — keep the coursebook as your stable reference in class, presenting sections or demonstrating from it when useful.
4. **Publish** — export the same source as standalone HTML or PDF for distribution or the web.

## Features

### The coursebook

- **Connected chapters** — a parent `coursebook.md` plus a `chapters/` folder of plain Markdown files; the link list defines the chapter order (structure below)
- **Continuous flow** — all chapters render into one scrollable document; section numbering continues across chapter boundaries (1, 1.1, 2, 2.1 …) and every section has a stable `#chapter/section` link
- **Table of contents** — auto-generated from headings with hierarchical section numbering
- **Per-heading go-up links** — a `▲` button beside every H2 returns to the chapter top
- **Collapsible chapter groups** — group labels in the sidebar expand/collapse their chapters; state persists across sessions

### Rich content

- **Markdown rendering** — markdown-it with tables, strikethrough, and task lists
- **Syntax highlighting** — Shiki (VS Code TextMate grammars, inline styles, no theme CSS needed)
- **Math** — KaTeX for inline (`$...$`) and display (`$$...$$`) equations
- **Diagrams** — D2 for flowcharts, sequence diagrams, etc., plus raw SVG for custom visuals
- **Adaptive diagram sizing** — diagrams render at their natural size (never stretched to the column) and scale down proportionally when taller than 75% of the viewport; click one to read it full-size. A fence's `height=` option overrides the cap per diagram: `height=300` (pixels), any CSS length such as `height=80vh`, or `height=none` for full natural height in the page flow
- **Tap to expand media** — click or tap any image or diagram to open it full-size over a dimmed backdrop (`Esc` or a click closes it). On phones this is how a wide diagram, or an image a table crops to a shared height, becomes readable
- **Copy to clipboard** — one-click copy on every code block
- **Runnable code blocks** — fenced `python` and `javascript` blocks marked with `run` in the fence info string get a Run button beside Copy: the code executes in the browser (Python via Pyodide/WebAssembly, preloaded in the background from the CDN, ~10 MB) with stdout/stderr streaming into an output panel and a Stop button for runaway loops. Opt-in by design: blocks that need files, packages, or the page itself stay non-runnable. Blocks that call `input()`/`prompt()` run from _provided_ lines fed in order (running out is a real `EOFError`): a `stdin="Ada\n42"` fence option seeds a collapsed Provided input panel on a fixed example block (expand it to edit the lines; seeded blocks omit the code-edit button, so the seed always matches the code), while unseeded blocks reveal the panel on the first Run click and bind the lines to the current code. Editing the code clears them rather than feeding them to the new program. REPL transcripts (`>>>` prompts) are stripped before running. Works in the app and in the static HTML export
- **Turtle stage blocks** — a `python` fence marked `stage` gets a drawing stage under the code instead of only text output: a built-in turtle API (`forward`, `right`, `color`, … — no import) records the drawing as the program runs and replays it line by line as SVG, so students edit the numbers and redraw. Print output still appears below the stage; a failure keeps whatever was drawn before it. Standard turtle code (`import turtle`, `Turtle()` objects) runs unchanged, and drawings are live-only in exports
- **Themes** — light/dark mode with eight palettes (Espresso, Copper Brown, Teal, Royal Blue, Ocean Blue, Forest Green, Burgundy, Charcoal), each with subtly tinted surfaces
- **Settings modal** — theme and palette selection

### Index and links

- **Indexed terms** — mark terms with `==double equals==` for a dotted underline; every occurrence is collected into a generated index with per-section links, hover tooltips ("Also in: …"), and a highlight flash when you navigate from the index
- **Link previews** — hover a link for a moment to see a summary popup. Links into the same workbook (chapters, sections, and the index's per-term locator links) preview instantly, read from the loaded content with no network. External previews are fetched when the coursebook opens, and on first hover for links the preload has not covered yet (new links, rate-limit cooldowns, standalone documents). Wikipedia links use the Wikipedia summary API; other links go through r.jina.ai, and pages that fail or demand sign-in show no popup.
- **Python built-in docs cards** — inline code mentions of Python built-ins (`len`, `len(x)`, `sorted`) preview the official signature and summary right on the page; on touch devices, tapping the mention opens the card instead of navigating. Cards are served from a dataset generated at build time, so they appear instantly, work offline, and ship in the HTML export
- **Link validation** — broken chapter links, missing images, and dead `#hash` targets are reported when a coursebook loads and before you save

### Editing

- **CodeMirror editor** — syntax-highlighted Markdown editing with live preview sync, find/replace, folding, and undo/redo that survives chapter switches and walks across previously edited chapters when one chapter's history runs out
- **Live preview on save** — when a coursebook is opened from disk (Chrome/Edge), files edited and saved in an external editor are detected automatically: by default a prompt offers to reload (plus an "Always auto-reload" shortcut that turns the setting on), and with "Auto-reload files changed on disk" enabled in Settings the preview re-renders just the changed section without asking; unsaved in-app edits always win, and structural `coursebook.md` changes reload the coursebook (when auto-reload is enabled)
- **Reload Coursebook** — File → Reload Coursebook re-reads the coursebook from disk without re-opening it: fresh files for everything you have not edited, while unsaved in-app edits are kept (in every mode that can re-read: disk folders and URL-loaded coursebooks). Firefox/Safari cannot see file changes after a folder is opened (the browser only provides selection-time copies), so there the action explains the limitation and a re-open picks up the latest files
- **Source jump** — in edit mode, clicking a heading or paragraph in the preview scrolls the editor to that line (highlighted with an accent tint)
- **Code-block Tab** — Tab/Shift+Tab indent and dedent inside fenced code blocks; Tab in prose keeps its browser focus role

### Presenting

- **Presentation mode** — does not create a separate deck; it displays the same coursebook in a projector-friendly second window, with scroll-and-spotlight navigation, a "Section 3 of 12" progress overlay, a `?` shortcuts sheet, and a `B` black-out screen; it auto-places on a second display or projector (Chrome/Edge) and auto-fullscreens there, while the main window stays interactive for editing and notes

### Publishing

- **Static export** — `npm run build` produces a standalone HTML site: a header with the coursebook title, a chapter/TOC sidebar (an overlay drawer on phones), presentation mode on desktop, dual-theme code highlighting, reading aids, index, and link tooltips — readable even with JavaScript disabled, and navigable with a screen reader. The exported viewer opens in the reader's light/dark reading mode and remembers their toggle choice per book; the color palette stays the author's choice. The same coursebook can also be printed to PDF per chapter range (see the export sections below)

## Quick Start

```bash
npm install
npm run dev
```

Open `http://127.0.0.1:8200` in your browser.

## Project Structure

A coursebook is a folder with a parent Markdown file and a `chapters/` directory:

```
my-coursebook/
├── coursebook.md            # parent: course title, intro, chapter list
├── chapters/
│   ├── 01-introduction.md
│   ├── 02-variables.md
│   └── ...
└── assets/                  # images, diagrams
```

The parent `coursebook.md` is a normal Markdown file. The chapter list is a plain bullet list of links:

```markdown
# My Coursebook

Welcome to the course...

## Chapters

- [Getting Started](chapters/01-getting-started.md)
- [Writing Content](chapters/02-writing-content.md)
- [Rich Content](chapters/03-rich-content.md)
- [Present and Export](chapters/04-present-and-export.md)
```

No manifest, no JSON, no config. The link order defines the chapter order. A chapter file whose name starts with `00-` is an optional prequel numbered as chapter 0 (`0`, `0.1`, …): it keeps its listed position and appears in the full book, but does not consume a later chapter number.

### Grouping chapters

An H2 or H3 heading immediately before chapter links becomes a collapsible group label in the sidebar. This lets you organize chapters into weeks, modules, or any grouping you like:

```markdown
# My Coursebook

## Chapters

### Week 1

- [Introduction](chapters/01-introduction.md)
- [Variables](chapters/02-variables.md)

### Week 2

- [Conditionals](chapters/03-conditionals.md)
- [Loops](chapters/04-loops.md)
```

Each group label is clickable — readers can collapse or expand its chapters. Collapsed state persists across sessions.

### Sample coursebook

This repo includes a sample coursebook in `docs/`:

```
docs/
├── coursebook.md            # parent file (CoursebookMD User Guide)
└── chapters/
    ├── 01-getting-started.md
    ├── 02-writing-content.md
    ├── 03-rich-content.md
    └── 04-present-and-export.md
```

The app loads `docs/coursebook.md` by default on startup.

## Development

```bash
npm run dev          # start dev server
npm run build        # build static HTML to dist/
npm run preview      # preview the build locally
npm run export:html  # export a coursebook to standalone HTML from the CLI
npm run lint            # run eslint
npm run format:check    # check formatting
npm run format:write    # fix formatting
npm run test:e2e:install # install Playwright Chromium browser
npm run test:e2e       # run Playwright end-to-end tests
npm run test:e2e:fast  # run the core-flow browser tests while iterating
```

## Link previews

CoursebookMD fetches previews for external links as soon as a coursebook loads and caches them in memory. Wikipedia links use the Wikipedia REST API; other links use the [Jina AI Reader](https://jina.ai/reader). The popup renders the summary as formatted Markdown, and sign-in or blocked pages are detected and do not produce a popup. Links the preload has not covered yet — added since the last open, missed during a rate-limit cooldown, or in a standalone document — are fetched the first time you hover them.

Links into the same workbook — chapter links rewritten to `#chapter-slug` and raw `#heading` anchors — use no network at all: hovering one shows the target section's title and opening content, read straight from the rendered page. Index locator links work the same way: each one anchors an occurrence of the term, so hovering it previews the subsection the occurrence lives in. The popup's title performs the link's own action instead of opening a new tab — including the index locator's jump-and-flash — and the preview works the same way in the exported HTML viewer. Previews appear after a brief pointer dwell (~0.2 s), so moving the mouse across a link-rich paragraph does not flash popups; keyboard focus still previews immediately.

To pre-build a `previews.json` cache for faster loads and fewer API calls:

```bash
# Set JINA_API_KEY in .env for generic links (optional but recommended)
node --env-file=.env tools/build-previews.mjs docs/coursebook.md

# Or for a single chapter
node --env-file=.env tools/extract-previews.mjs chapters/01-introduction.md
```

The app will load `previews.json` from the coursebook directory automatically.

### Python built-in function docs

Inline code spans that mention a Python built-in turn into links that preview the official documentation without leaving the page. A mention is the bare name (`len`) or a call form (`len(name)`); other code (`subtotal`, `my_len`, `len(x) > 0`) stays plain. The card shows the function's real signature from the docs page (structural `/` and `*` markers dimmed, keyword defaults highlighted), a short summary, and for a few abstract builtins (`dir`, `help`) a small call → result example.

Everything is served from a dataset generated from docs.python.org at build time: cards appear instantly, work offline, and no docs page is ever fetched when hovering. On touch devices there is no hover, so tapping a mention opens the same card instead of navigating; tapping the mention again, tapping elsewhere, or scrolling closes it, and the card's title still opens the full docs page in a new tab. The exported HTML viewer ships the same cards, including the tap behavior.

The feature is scoped to Python's built-ins; how the dataset is generated and pinned to a docs version is covered in [docs/agent-reference.md](docs/agent-reference.md).

### Author doc cards: `doc-cards.md`

Any other API your course teaches — another language, a library, your own helper functions — gets the same cards through an optional `doc-cards.md` file next to `coursebook.md`. One `## Heading` per entry:

```markdown
## COUNT

https://www.postgresql.org/docs/current/functions-aggregate.html

Matches: `COUNT`, `COUNT(*)`, `count(*)`

Signatures:
```

COUNT(*)
COUNT(expression)

````

Counts rows, or non-null values of an expression, across the input rows.

Example:

```sql
SELECT COUNT(*) FROM orders WHERE shipped;
````

````

- The heading text is the card name and the default match (a bare mention or a call form like `name(...)`).
- A paragraph that is just a URL links the card to the docs page. It can also be a coursebook-relative path or an anchor-less entry: with no URL at all the card anchors to the glossary's own chapter, so include `doc-cards.md` as a chapter and it doubles as a printable function-reference appendix.
- `Matches:` adds exact match strings (inline code spans) beyond the heading name.
- `Signatures:` and `Example:` introduce the two code fences (one signature per line).
- Every other paragraph is summary prose; emphasis and inline code render in the card, links and images are not allowed.

The file can carry one config comment at the top: `<!-- doc-cards: packs=none -->` disables the bundled Python cards, and `packs=python, custom` selects packs. Cards work on hover and, on touch devices, on tap; they appear instantly and offline, ship in the HTML export (the exported viewer embeds the registry), and the glossary edits live — save the file and the cards update without reloading. Problems in the file surface as a toast and console warnings on open, and block the HTML export (the CLI's `--strict` flag also fails on warnings). Python docs attribution: signatures in the bundled pack come from the Python documentation (PSF license).

## Indexed terms

Mark a term with `==double equals==` to give it a dotted underline and collect it into an index that is built automatically:

```markdown
A ==variable== is a named location in memory.
````

Every occurrence of a term lands in one index entry. Each locator links to the occurrence and is labeled by its section number, hovering an occurrence shows a tooltip with the term's other locations ("Also in: …"), and following an index link flashes the term so it is easy to spot. The index ships in the app, in the HTML export, and in PDF exports — a PDF that covers only part of the book gets a filtered copy containing just its own chapters (`--no-index` skips it).

A term can carry aliases — extra names under which the same occurrence is listed. Text after a `|` inside the marks does not render:

```markdown
A ==for loop|loop== repeats a block of code.
```

The sentence shows "for loop", and the index gains both a "for loop" and a "loop" entry pointing at the same spot — useful when students might look a concept up under either name. Several aliases can be given (`==term|a|b==`). The alias syntax is unavailable inside table cells, where `|` ends the cell.

Marking guidelines, borrowed from professional book indexing:

- Mark the handful of terms a student would actually search for — a few key concepts per section, not every mention of a common word. An index is more than a concordance: passing mentions do not earn a locator.
- Prefer concrete noun phrases ("call stack", not "stack").
- Alias the other names a student might try (`==for loop|loop==`) instead of marking every synonym separately.
- Keep spelling consistent. Grouping and sorting are case-insensitive, and the first-seen casing is what the index displays.
- Terms are inline only and are never parsed inside code spans, so code identifiers stay out of the index naturally.

## Expandable disclosures

Wrap supporting material in native `<details>`/`<summary>` HTML to add optional depth without lengthening the main reading path. Disclosures render in the app, in the HTML export, and in PDF exports; collapsed content stays searchable, prints expanded in the PDF, and can be opened without JavaScript:

````markdown
<details>
<summary>Why does the original list change?</summary>

`copy = original` does not create a second list. Both names point at the
_same_ list object, so changes through either name are visible through both:

```python
print(copy is original)  # True
```

</details>
````

Everything between the tags is ordinary Markdown and starts collapsed. Two patterns work well:

- **A deeper explanation**, placed right after the passage it zooms into — the label names what the reader will discover ("Why does the original list change?", "Walk through the calculation").
- **A related case**, adjacent to its explanation — "Compare the boundary case", "See a common mistake".

Authoring rules:

- Keep the `<summary>` label plain text — Markdown inside it does not render.
- Keep the content flush left (indentation would become a code block) and leave a blank line before `</details>`.
- Do not put headings inside a disclosure — they would appear in the table of contents.
- Essential explanations must not depend on opening one. A disclosure adds depth; it never carries required content.

## Export to HTML from the CLI

Export HTML in the app produces a standalone HTML file you can share or upload (for example, to Teams). To generate the same file from the terminal:

```bash
node tools/export-html.mjs path/to/coursebook.md # writes the export to the current directory
node tools/export-html.mjs path/to/coursebook.md -o out.html
```

The script boots the dev server, opens the coursebook in headless Chromium, and saves the file produced by the app's own export action, so the output matches an in-browser export. Any `.md` file works — it does not have to be named `coursebook.md`.

## Export to PDF from the CLI

The standalone HTML export can also be printed to one or more PDFs with headless Chromium:

```bash
npm run export:pdf -- path/to/coursebook.md # whole book → output/pdf/<name>.pdf
npm run export:pdf -- path/to/coursebook.md --split chapters # one PDF per chapter
npm run export:pdf -- path/to/coursebook.md --chapters 1-8 -o week1.pdf
npm run export:pdf -- path/to/coursebook.md --presets weeks.json
```

`--out-dir` picks the output directory (default `output/pdf`), `--format a4` switches paper size from the default Letter, and `--keep-html` also saves the intermediate standalone HTML. By default each PDF gets a running header (course title on the left, the current chapter on every non-opening page) and a footer with page numbers, and opens at 80% zoom in viewers that honor the document's open action; `--no-header` skips the stamping pass. Chapter titles print in textbook style, with the number pulled out into a "Chapter N" kicker above the title. Chapter selection accepts chapter numbers, ranges (`1-8`), or section slugs, with `overview`/`index` excluded from chapter numbering.

Week- or part-style groupings cannot be detected from the coursebook itself, so named multi-PDF runs use a presets file:

```json
{
  "institution": "Example University",
  "campus": "Main Campus",
  "term": "Fall 2026",
  "outputs": [
    { "name": "Course-Notes" },
    { "name": "Course-Week-1-Chapters-1-8", "chapters": "1-8", "label": "Week 1" },
    { "name": "Course-Week-2-Chapters-9-10", "chapters": "9-10", "label": "Week 2" }
  ]
}
```

Each output can also carry a `"label"`, and `--label`, `--term`, `--institution`, and `--campus` (or the file's `"term"`/`"institution"`/`"campus"`) add a cover-style intro to page 1: the course title as the headline, the week label beneath it, and the institution, campus, and term as a small meta line, all centered on a taller first page.

Optional PDF metadata is left unset unless supplied: `--author`, `--subject`, `--keywords` (comma-separated), and `--language` (or matching top-level `"author"`, `"subject"`, `"keywords"`, and `"language"` fields in a presets file) populate the PDF info dictionary and XMP metadata.

PDFs that don't include the coursebook's index section automatically get one appended, filtered to the chapters they contain, so the dotted-underline indexed terms always have a lookup. Use `--no-index` to skip that.

Each PDF is tagged (accessible text), includes a bookmark outline built from the headings, and is rendered in the light theme regardless of the exporting machine's settings. Requires Chromium for Playwright (`npm run test:e2e:install`).

## Tech Stack

| Layer               | Tool        |
| ------------------- | ----------- |
| Build               | Vite        |
| Markdown            | markdown-it |
| Syntax highlighting | Shiki       |
| Math                | KaTeX       |
| Diagrams            | D2 + SVG    |
| Icons               | Lucide      |

## Notes

- The D2 diagram runtime is lazy-loaded, so it is only downloaded when a page contains a `d2` code fence. The runtime chunk is large (~8 MB after minification) because it bundles the D2 compiler and layout engine entirely on the client.
- Exported HTML files do not re-render D2 or raw SVG diagrams when the user toggles the theme in the exported file. Diagrams render light in both modes on a light panel (or use the D2 source's own `dark-theme-id`); everything else, including code highlighting, follows the viewer's theme choice.

## License

MIT
