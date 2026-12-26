# Rich Content

CoursebookMD can render more than plain text. This chapter shows code blocks with syntax highlighting, math with KaTeX, diagrams with D2 and raw SVG, and embedded iframes.

## Code blocks

Use triple backticks and a language name for syntax highlighting. CoursebookMD uses Shiki for code blocks.

```python run
def greet(name):
    return f"Hello, {name}!"

print(greet("CoursebookMD"))
```

Each code block gets a **Copy** button in the top-right corner. Fenced `python` and `javascript` blocks can also be made **runnable** by adding `run` to the fence info string: the marked block gets a **Run** button next to Copy, and the code runs entirely in your browser — nothing is sent anywhere. The Python runtime (about 10 MB) loads quietly in the background while you read, so the first run is ready when you are. Keep blocks that need files, packages, or the surrounding page non-runnable.

```javascript
function toggleTheme() {
  const html = document.documentElement;
  const current = html.getAttribute("data-theme");
  const next = current === "dark" ? "light" : "dark";
  html.setAttribute("data-theme", next);
}
```

```javascript run
const total = [1, 2, 3, 4].reduce((sum, n) => sum + n, 0);
console.log(`Total: ${total}`);
```

REPL transcripts run too: the `>>>` prompts (and the shown output) are stripped, and only the statements execute.

```python run
>>> name = "CoursebookMD"
>>> print(f"Hello, {name}!")
Hello, CoursebookMD!
```

Programs that call `input()` (or JavaScript `prompt()`) take their answers from a **Provided input** strip at the top of the code block: the lines you supply are fed to the program in order when you press Run. This is not live typing, and running out of lines ends the program with the usual `EOFError`. The output header reports how many lines were used. An author can seed the panel with a `stdin="…"` fence option, using `\n` between lines; a seeded block is a fixed worked example, so its code has no Edit button (the seed always matches the code), but the input lines themselves stay editable. The strip starts collapsed to its “Provided input” summary bar and expands when you click it:

```python run stdin="Ada\n42"
name = input("What's your name? ")
age = int(input("How old are you? "))
print(f"Hello, {name}. You'll be {age + 1} next year.")
```

For an exercise students should modify, omit `stdin=`: the block stays editable, and the first Run click reveals the empty input panel instead of executing. Enter the lines, then press Run again. Lines are bound to the exact code they were entered for; editing the code clears them and asks again, so yesterday’s answers are never fed to today’s program.

### Drawing with turtle (stage blocks)

A `python` block marked `stage` (instead of `run`) draws under the code instead of only printing, keeping the same Run and Edit buttons. The turtle API works without an import (`import turtle` also works): `forward(n)`, `left(deg)`, and more. It starts centered facing right, y up; Run animates line by line, and printed output still appears below the stage. Edit the numbers and run again to redraw; a failed program keeps what it drew.

Standard turtle code runs as-is (bare functions, `import turtle`, `from turtle import *`, `Turtle()` objects; a placeholder `Screen` is provided). Fills and stamping are not supported. Drawings are live-only: exports ship the code and Run button, and presentation shows the stage as last sent, so run a demonstration before presenting.

```python stage
for i in range(60):
    forward(i * 3)
    right(59)
```

Change 59 to 58 or 60 and run again — only one of them closes into a near-perfect polygon. Combine `penup()` with `goto(x, y)` to draw disconnected shapes, and `color("red")` or `width(3)` to restyle the lines that follow.

## Math with KaTeX

Math is written in LaTeX notation between dollar signs, and KaTeX renders it in the page. Inline math uses single dollar signs and stays inside the sentence: writing `$E = mc^2$` renders $E = mc^2$.

Display math uses double dollar signs on their own lines and gets a centered line of its own. You write this:

```
$$
\int_{a}^{b} f(x) dx = F(b) - F(a)
$$
```

and it renders as:

$$
\int_{a}^{b} f(x) dx = F(b) - F(a)
$$

A literal dollar sign is escaped with a backslash (`\$`) so it is not mistaken for the start of math: "the notebook costs \$5".

Everything else — fractions, roots, symbols, Greek letters, aligned equations — follows standard LaTeX syntax inside the same delimiters. The [KaTeX documentation](https://katex.org/docs/supported) lists every supported function and symbol.

## Diagrams with D2

D2 code fences render as diagrams:

```d2 caption="Simple workflow"
direction: right

Start: Start here
Decision: Should we proceed?
Action: Do the work
End: Done

Start -> Decision
Decision -> Action: yes
Decision -> End: no
Action -> End
```

Diagrams are rendered at up to 90% of the content width and capped at 75% of the viewport height so they stay readable on small screens.

Diagrams render with the light theme in both light and dark app modes; in dark mode they sit on a light panel so they stay readable. If you style shapes yourself, the diagram keeps your colors exactly as written. You can also opt into a dark palette for dark mode with `vars: { d2-config: { dark-theme-id: 200 } }`.

```d2 caption="Customized flowchart"
direction: right

read: Read
eval: Evaluate

read.style: { fill: "#bbdefb"; stroke: "#1976d2" }
eval.style: { fill: "#ffe0b2"; stroke: "#f57c00" }
read -> eval
```

Captions are specified as `caption="..."` in the fence info-string. Each captioned diagram gets a sequential numbered label (`Figure 1.`, `Figure 2.`) just like images. When a diagram needs a longer accessible description, add `description="..."` to the same fence info-string; the SVG exposes it through `aria-describedby` without repeating the caption.

## Custom SVG

For full visual control, write raw SVG code fences. The SVG is sanitized before rendering. You can define your own colors directly with `fill` and `stroke` attributes. The example below uses a fixed palette for a three-stage workflow with a feedback loop.

```svg caption="Three-stage workflow"
<svg viewBox="0 0 560 200" xmlns="http://www.w3.org/2000/svg">
  <rect x="0" y="0" width="560" height="200" rx="12" fill="#f8f9fa" stroke="#d1d5db" stroke-width="1" />
  <defs>
    <marker id="arrowhead" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
      <path d="M 0 0 L 10 5 L 0 10 z" fill="#4b5563" />
    </marker>
  </defs>
  <rect x="30" y="65" width="130" height="60" rx="10" fill="#4a90d9" stroke="#2c5aa0" stroke-width="2" />
  <text x="95" y="100" text-anchor="middle" fill="#ffffff" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="14" font-weight="500">Author</text>
  <path d="M 160 95 L 200 95" fill="none" stroke="#4b5563" stroke-width="2" marker-end="url(#arrowhead)" />
  <rect x="210" y="65" width="130" height="60" rx="10" fill="#5bb66d" stroke="#3a7d44" stroke-width="2" />
  <text x="275" y="100" text-anchor="middle" fill="#ffffff" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="14" font-weight="500">Review</text>
  <path d="M 340 95 L 380 95" fill="none" stroke="#4b5563" stroke-width="2" marker-end="url(#arrowhead)" />
  <rect x="390" y="65" width="130" height="60" rx="10" fill="#e6a23c" stroke="#a36f1b" stroke-width="2" />
  <text x="455" y="100" text-anchor="middle" fill="#ffffff" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="14" font-weight="500">Publish</text>
  <path d="M 455 125 C 455 175, 95 175, 95 125" fill="none" stroke="#4b5563" stroke-width="2" marker-end="url(#arrowhead)" />
  <text x="275" y="185" text-anchor="middle" fill="#374151" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="12">Iterate on feedback</text>
</svg>
```

Replace the hex colors with your own palette to match your course.

## Iframes

CoursebookMD allows raw HTML, so you can embed iframes directly. This is useful for videos, maps, or external tools.

<iframe
  srcdoc='<h1>Hello from an iframe</h1><p>This content lives inside an inline frame.</p>'
  title="Sample iframe"
></iframe>

Use `srcdoc` for self-contained iframe content, or `src` to load an external page when the site permits embedding.

> **Note on `srcdoc`:** For security, CoursebookMD forces `sandbox=""` on any `srcdoc` iframe that does not already have a `sandbox` attribute. This makes the inline content run in a unique origin so it cannot access or influence the surrounding page. Add your own `sandbox` attribute only if you know exactly which permissions the content needs (for example, `sandbox="allow-scripts"`).

### External iframe

This example embeds a public demo page from httpbin:

<iframe
  src="https://httpbin.org/html"
  title="External demo page"
  loading="lazy"
></iframe>

> **Note on `src` iframes:** CoursebookMD does not automatically add `sandbox` to `src` iframes. Many embedded services (YouTube, maps, etc.) need to run scripts inside the frame, and an empty sandbox would break them. Add `sandbox` only if you specifically want to restrict the embedded site.

### Video embeds

You can embed videos from YouTube and other platforms using their embed URLs:

<iframe
  src="https://www.youtube.com/embed/8mAITcNt710"
  title="Harvard CS50 — Full Computer Science University Course"
  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
  allowfullscreen
></iframe>

> **Note:** Video embeds work in the live app and when the exported HTML is served over HTTP. When opening the exported file directly from disk (`file://` protocol), some browsers may block the embed for security reasons.

## Expandable disclosures

Wrap supporting material in `<details>`/`<summary>` HTML to add optional depth without lengthening the reading path. Disclosures start collapsed, work in the app and in every export, and their content stays searchable.

<details>
<summary>What is allowed inside a disclosure?</summary>

Any ordinary Markdown: paragraphs, lists, tables, fenced code blocks, math, and diagrams. Leave a blank line after `</summary>` and before `</details>`, and keep the content flush left — indentation would turn it into a code block.

</details>

<details>
<summary>See what happens in a PDF export</summary>

The PDF export prints ordinary disclosures open inline, so supporting content is included in a readable form even though a PDF cannot expand anything. Collapsed content is also included in the HTML export's full-text search: a hit inside a closed disclosure opens it before scrolling there.

</details>

### Answer reveals in PDF exports

Mark a worked answer with `class="answer-reveal"` and label it for print with `data-answer-label`:

<details class="answer-reveal" data-answer-label="4.2 Arithmetic Operators">
<summary>Show answer</summary>

`-7 % 2` produces `1`. The quotient `-4` and remainder `1` satisfy `2 * -4 + 1 = -7`.

</details>

In the app and the HTML export, an answer reveal behaves like any other disclosure: inline, collapsed, opened with its summary. When an answer reveal immediately follows a `Try It Yourself` callout, CoursebookMD numbers the prompt per chapter and gives both the prompt and the answer the same title from `data-answer-label` — for example, `Try It Yourself 2.1 — From Folder to Program`. The prompt title appears in every view, while the matching answer title appears in the PDF answers section.

In a PDF export only, each answer reveal is moved out of its inline position to the end of its enclosing coursebook section — normally its chapter, just before the chapter’s References heading when it has one — in source order, under a generated “Answers” heading. It prints expanded as a static block headed with the shared prompt label, or with `Answer: ...` when unpaired (from `data-answer-label`, falling back to the summary text — or plain “Answer” when the summary is the generic “Show answer”), and with no “Show answer” control. Chapters without answer reveals get no “Answers” heading, and ordinary disclosures are unaffected.
