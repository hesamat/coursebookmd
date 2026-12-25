/**
 * Shared run- and edit-button behavior for fenced python/javascript code
 * blocks.
 *
 * ContentEnhancer creates these buttons in the main app (per-button
 * listeners, like the copy button), and export-runtime.js wires the
 * serialized buttons through delegated clicks. Both surfaces call
 * handleRunAction / handleEditAction, so the behavior lives here exactly once.
 *
 * The execution engine (core/code-runner.js, which pulls in the inline
 * worker and its ~10 MB Pyodide download) is imported lazily. On pages with
 * a runnable Python block the runtime is preloaded in the background
 * (schedulePythonWarm), so the first click has no download stall.
 */

import { icon } from "../core/icon.js";
import { normalizeCodeLanguage } from "../core/utils.js";

const RUNNABLE_LANGUAGES = new Set(["python", "javascript"]);

const activeSessions = new Map(); // run id → { stop() }
let runCounter = 0;

let runnerPromise = null;
function loadRunner() {
  if (!runnerPromise) {
    runnerPromise = import("../core/code-runner.js");
  }
  return runnerPromise;
}

/** Swap in a fake runner module (must expose runCode) for unit tests. */
export function _overrideRunnerForTests(mod) {
  runnerPromise = Promise.resolve(mod);
}

function defaultSchedule(fn) {
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(fn);
  } else {
    setTimeout(fn, 2500);
  }
}

/**
 * Kick off the background Python preload once, when the content contains a
 * runnable Python block. Idle-scheduled so it never competes with render;
 * the runner itself ignores repeat calls and production builds only.
 * @param {ParentNode} rootEl
 * @param {{ schedule?: (fn: () => void) => void }} [opts] injected scheduler for unit tests
 */
export function schedulePythonWarm(rootEl, opts = {}) {
  if (!rootEl) return;
  const hasPython = Array.from(rootEl.querySelectorAll("pre")).some(
    (pre) =>
      normalizeCodeLanguage(languageOf(pre)) === "python" && isRunnableCodeBlock(pre),
  );
  if (!hasPython) return;
  (opts.schedule ?? defaultSchedule)(() => {
    loadRunner()
      .then((runner) => runner.warmPython?.())
      .catch(() => {
        // No warm runtime is fine — the first run cold-starts instead.
      });
  });
}

function languageOf(pre) {
  const codeEl = pre.querySelector(":scope > code");
  return (
    pre.getAttribute("data-lang") ||
    codeEl?.className.match(/(?:lang|language)-(\S+)/)?.[1] ||
    "text"
  );
}

/**
 * A fenced block is runnable when its language is python or javascript and
 * the author opted in with `run` in the fence info string. Opt-in, not
 * opt-out: course code routinely needs things the browser sandbox cannot
 * provide (files, packages, the page itself), so a block only gets a Run
 * button when the author knows it works standalone. input()/prompt() are
 * served from provided lines instead (see the input panel below).
 * @param {HTMLElement} pre
 * @returns {boolean}
 */
/**
 * A python block with `stage` in the fence info string runs as a turtle
 * drawing: the worker records turtle ops and the stage panel replays
 * them. Stage implies runnable (python only in v1).
 * @param {HTMLElement} pre
 * @returns {boolean}
 */
// Fence flags with every key=value option (quoted or bare) removed, so
// a seed like stdin="run" never reads as the run flag, and
// run stdin="stage" never enables the turtle stage.
function fenceFlags(pre) {
  return (pre?.getAttribute("data-info") || "").replace(
    /\b[\w-]+\s*=\s*(?:"[^"]*"|'[^']*'|\S+)/g,
    " ",
  );
}

export function isStageCodeBlock(pre) {
  if (!pre || pre.closest(".d2-diagram, .svg-diagram")) return false;
  if (!/\bstage\b/.test(fenceFlags(pre))) return false;
  if (normalizeCodeLanguage(languageOf(pre)) !== "python") return false;
  return currentCodeSource(pre).trim() !== "";
}

export function isRunnableCodeBlock(pre) {
  if (isStageCodeBlock(pre)) return true;
  if (!pre || pre.closest(".d2-diagram, .svg-diagram")) return false;
  if (!/\brun\b/.test(fenceFlags(pre))) return false;
  const source =
    pre.getAttribute("data-source") ??
    pre.querySelector(":scope > code")?.textContent ??
    "";
  if (source.trim() === "") return false;
  return RUNNABLE_LANGUAGES.has(normalizeCodeLanguage(languageOf(pre)));
}

// ---- Provided stdin ----

/**
 * Author-supplied example input from a `stdin="…"` fence option, with
 * literal `\n` separating lines (the info string is a single line).
 * Returns the lines, or null when the fence carries no seed. A seeded
 * block is a fixed worked example: its code is not editable in place, so
 * the seed can never be fed to a pasted-in replacement program.
 * @param {HTMLElement} pre
 * @returns {string[] | null}
 */
export function stdinSeedLines(pre) {
  const info = pre?.getAttribute("data-info") || "";
  const match = info.match(/\bstdin\s*=\s*(?:(["'])(.*?)\1|(\S+))/);
  if (!match) return null;
  const raw = match[2] ?? match[3] ?? "";
  return raw.replace(/\\n/g, "\n").replace(/\\t/g, "\t").split("\n");
}

export function hasStdinSeed(pre) {
  return stdinSeedLines(pre) !== null;
}

function pristineCodeSource(pre) {
  return (
    pre?.getAttribute("data-source") ??
    pre?.querySelector(":scope > code")?.textContent ??
    ""
  );
}

/**
 * Whether this source reads provided lines (python input()/stdin,
 * javascript prompt()). Detection is only used to decide when to reveal
 * the input panel — false positives just show an extra editable box,
 * false negatives fall back to the seed/prompt-first flow on later runs.
 */
export function needsStdin(lang, code) {
  if (!code) return false;
  // Word-level, not call-level: aliases (`ask = input`), imports
  // (`from builtins import input`, `from sys import stdin`) and direct
  // reads (`stdin.readline()`, `open(0).readline()`) should still reveal
  // the panel.
  if (lang === "python") {
    return (
      /\binput\b/.test(code) || /\bstdin\b/.test(code) || /\bopen\(\s*0\b/.test(code)
    );
  }
  if (lang === "javascript") return /\bprompt\b/.test(code);
  return false;
}

function splitInputLines(value) {
  return value === "" ? [] : value.split("\n");
}

// panel -> { sourceForLines: string | null, open: boolean }: the exact
// source the panel's lines were provided for, plus disclosure state.
// Lines never execute for a different source — a mismatch clears them
// instead of warning-and-continuing. The field starts collapsed (a slim
// summary bar under the code) and expands only on demand.
const inputSessions = new WeakMap();

// The panel's effective input lines. An empty textarea normally means no
// lines, but a `stdin=""` seed deliberately provides one blank line and
// must keep that meaning until the source changes.
function inputLinesOf(panel) {
  const value = panel?.querySelector(".code-input-area")?.value ?? "";
  const state = panel ? inputSessions.get(panel) : null;
  if (state?.blankSeed && value === "") return [""];
  return splitInputLines(value);
}

// Grow the field to fit its lines via the rows attribute (CSS
// max-height caps it, then it scrolls). Rows — unlike scrollHeight
// sizing — also work when the section is enhanced while hidden. Also
// refreshes the collapsed bar's line count.
function sizeInputArea(panel) {
  const area = panel?.querySelector(".code-input-area");
  if (!area) return;
  const count = inputLinesOf(panel).length;
  area.setAttribute("rows", String(Math.max(count, 1)));
  const countEl = panel.querySelector(".input-count");
  if (countEl) countEl.textContent = count === 1 ? "1 line" : `${count} lines`;
}

function applyInputPanelOpen(panel, open) {
  panel.classList.toggle("is-collapsed", !open);
  panel.querySelector(".input-toggle")?.setAttribute("aria-expanded", String(open));
}

function initInputSession(panel, pre) {
  let state = inputSessions.get(panel);
  if (state) return state;
  const area = panel.querySelector(".code-input-area");
  const seed = pre ? stdinSeedLines(pre) : null;
  const pristine = pre ? pristineCodeSource(pre) : "";
  const seeded = seed !== null && currentCodeSource(pre) === pristine;
  if (seeded && area) area.textContent = seed.join("\n");
  state = {
    sourceForLines: seeded ? pristine : null,
    // stdin="" is one blank line, but the resulting empty textarea is
    // indistinguishable from "no lines": remember the intent.
    blankSeed: seeded && seed.length === 1 && seed[0] === "",
    open: !panel.classList.contains("is-collapsed"),
  };
  inputSessions.set(panel, state);
  area?.addEventListener("input", () => {
    const state = inputSessions.get(panel);
    // Answers typed after a code edit bind to the current source, so
    // editing the code again clears them instead of leaving stale ones.
    // Resolve the pre at event time: a theme re-highlight replaces the
    // pre element and carries this panel over to the new one, so the
    // captured pre may be detached by the time the user types.
    const currentPre = panel.closest("pre") ?? pre;
    if (state && currentPre && state.sourceForLines === null) {
      state.sourceForLines = currentCodeSource(currentPre);
    }
    sizeInputArea(panel);
  });
  panel.querySelector(".input-toggle")?.addEventListener("click", (event) => {
    // Exported viewers also delegate this click on the container; without
    // this the two handlers toggle twice and the disclosure never moves.
    event.stopPropagation();
    if (toggleInputPanel(panel)) {
      panel.querySelector(".code-input-area")?.focus();
    }
  });
  applyInputPanelOpen(panel, state.open);
  return state;
}

/**
 * Expand or collapse the provided-input field (the summary bar toggles
 * it; the prompt-first gate expands it). Returns the new open state.
 * @param {HTMLElement} panel
 * @param {boolean} [open] - explicit target state; flips when omitted
 */
export function toggleInputPanel(panel, open) {
  if (!panel) return false;
  let state = inputSessions.get(panel);
  if (!state) {
    const runId = panel.getAttribute("data-run-for");
    const pre =
      panel.previousElementSibling?.tagName === "PRE"
        ? panel.previousElementSibling
        : document.querySelector(`pre[data-run-id="${runId}"]`);
    state = initInputSession(panel, pre);
  }
  state.open = open ?? !state.open;
  applyInputPanelOpen(panel, state.open);
  if (state.open) sizeInputArea(panel);
  return state.open;
}

/**
 * Find or create the provided-input strip for this pre, as the first
 * child inside the code card (its top strip, replacing the language
 * badge row while present). Seeded blocks get the strip at enhance
 * time, prefilled and collapsed; unseeded blocks get it on the
 * prompt-first Run click, auto-expanded. The seed is loaded as the
 * textarea's default text so it serializes into exports/clones.
 * @param {HTMLElement} pre
 */
export function ensureInputPanel(pre) {
  if (!pre) return null;
  const runId = ensureRunId(pre);
  let panel = document.querySelector(`.code-input-panel[data-run-for="${runId}"]`);
  if (!panel) {
    panel = document.createElement("div");
    panel.className = "code-input-panel is-collapsed";
    panel.setAttribute("data-run-for", runId);
    panel.setAttribute("role", "region");
    panel.setAttribute("aria-label", "Provided input");

    const head = document.createElement("div");
    head.className = "input-head";
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "input-toggle";
    toggle.setAttribute("aria-expanded", "false");
    toggle.setAttribute("aria-controls", `code-input-${runId}`);
    const chevron = document.createElement("span");
    chevron.className = "input-chevron";
    chevron.setAttribute("aria-hidden", "true");
    const chevronIcon = icon("chevron-down", { size: "sm" });
    if (chevronIcon) chevron.appendChild(chevronIcon);
    const label = document.createElement("span");
    label.className = "input-label";
    label.textContent = "Provided input";
    const count = document.createElement("span");
    count.className = "input-count";
    toggle.append(chevron, label, count);
    const hint = document.createElement("span");
    hint.className = "input-hint";
    hint.id = `code-input-hint-${runId}`;
    hint.textContent =
      normalizeCodeLanguage(languageOf(pre)) === "javascript"
        ? "One line per prompt() call."
        : "One line per input() call.";
    head.append(toggle, hint);

    const area = document.createElement("textarea");
    area.className = "code-input-area";
    area.id = `code-input-${runId}`;
    area.setAttribute("aria-label", "Provided input lines");
    area.setAttribute("rows", "1");
    area.setAttribute("wrap", "off");
    area.setAttribute("spellcheck", "false");
    area.setAttribute("autocapitalize", "off");
    area.setAttribute("autocomplete", "off");
    area.setAttribute("autocorrect", "off");
    area.setAttribute("aria-describedby", `code-input-hint-${runId}`);

    panel.append(head, area);
  }
  // Shipped/cloned panels (HTML export, present window) arrive without
  // session state: initialize the binding and listeners on first use.
  initInputSession(panel, pre);
  // The strip lives inside the code card, at the top, so it reads as
  // part of the block rather than a detached form below it.
  if (panel.parentElement !== pre || pre.firstElementChild !== panel) {
    pre.prepend(panel);
  }
  sizeInputArea(panel);
  return panel;
}

/**
 * If the panel's lines were provided for a different source than
 * `source`, clear them (and unbind) so they can never be fed to changed
 * code. Returns "cleared" when that happened, otherwise null.
 */
function syncInputPanelToSource(panel, source) {
  const state = panel ? inputSessions.get(panel) : null;
  if (!state || state.sourceForLines === null) return null;
  if (state.sourceForLines === source) return null;
  const area = panel.querySelector(".code-input-area");
  if (area) area.value = "";
  state.sourceForLines = null;
  state.blankSeed = false;
  sizeInputArea(panel);
  return "cleared";
}

function inputPanelFor(pre) {
  const runId = pre?.getAttribute("data-run-id");
  if (!runId) return null;
  return document.querySelector(`.code-input-panel[data-run-for="${runId}"]`);
}

function setRunButtonRunning(button, running) {
  if (!button) return;
  button.classList.toggle("is-running", running);
  const svg = button.querySelector("svg");
  if (svg) svg.remove();
  const next = icon(running ? "stop" : "play", { size: "sm" });
  if (next) button.appendChild(next);
  button.setAttribute("aria-label", running ? "Stop code" : "Run code");
  button.setAttribute("title", running ? "Stop" : "Run");
}

function ensureRunId(pre) {
  let runId = pre.getAttribute("data-run-id");
  if (!runId) {
    // Exported documents keep their run IDs while the viewer's counter
    // restarts at zero: skip anything already in the document or a new
    // block would take over another block's panels.
    do {
      runId = `run-block-${++runCounter}`;
    } while (
      document.querySelector(
        `[data-run-id="${runId}"], [data-run-for="${runId}"], [data-stage-for="${runId}"]`,
      )
    );
    pre.setAttribute("data-run-id", runId);
  }
  return runId;
}

function runHeadOf(panel) {
  let head = panel.querySelector(".run-head");
  if (!head) {
    head = document.createElement("div");
    head.className = "run-head";
    const label = document.createElement("span");
    label.className = "run-label";
    label.textContent = "Output";
    head.appendChild(label);
    panel.prepend(head);
  }
  return head;
}

function runBodyOf(panel) {
  let body = panel.querySelector(".run-body");
  if (!body) {
    body = document.createElement("div");
    body.className = "run-body";
    panel.appendChild(body);
  }
  return body;
}

/** Build (or rebuild) the panel's header row and output body. */
function buildRunChrome(panel) {
  runHeadOf(panel);
  runBodyOf(panel);
}

/**
 * Find or create the output panel that belongs to this pre, inserted as
 * its next sibling. The lookup is document-wide so a block that was run
 * inside the media-zoom stage reuses (and moves) the same panel instead
 * of spawning a second one.
 * @param {HTMLElement} pre
 * @returns {HTMLElement}
 */
export function ensureOutputPanel(pre) {
  const runId = ensureRunId(pre);
  let panel = document.querySelector(`.code-run-output[data-run-for="${runId}"]`);
  if (!panel) {
    panel = document.createElement("div");
    panel.className = "code-run-output";
    panel.setAttribute("data-run-for", runId);
    panel.setAttribute("role", "region");
    panel.setAttribute("aria-label", "Code output");
  }
  buildRunChrome(panel);
  // Keep the turtle stage (when present) between the code and its
  // output. (The input strip lives inside the code card, so it is not
  // part of this sibling chain.)
  const stagePanel = document.querySelector(`.turtle-stage[data-stage-for="${runId}"]`);
  const anchor = stagePanel?.previousElementSibling === pre ? stagePanel : pre;
  if (panel.previousElementSibling !== anchor) {
    anchor.after(panel);
  }
  return panel;
}

function panelStatus(panel, message) {
  const head = runHeadOf(panel);
  let status = head.querySelector(".run-status");
  if (!message) {
    status?.remove();
    return;
  }
  if (!status) {
    status = document.createElement("span");
    status.className = "run-status";
    status.setAttribute("aria-live", "polite");
    head.appendChild(status);
  }
  status.textContent = message;
}

/**
 * Append one streamed chunk to the panel. Each chunk becomes its own span
 * so stdout and stderr can carry different styling.
 * @param {HTMLElement} panel
 * @param {"stdout"|"stderr"} stream
 * @param {string} text
 */
export function appendRunOutput(panel, stream, text) {
  panelStatus(panel, null);
  const span = document.createElement("span");
  span.className = stream === "stderr" ? "run-stderr" : "run-stdout";
  span.textContent = text;
  runBodyOf(panel).appendChild(span);
}

/**
 * A completed run with no stdout/stderr gets an explicit muted note in the
 * body — an empty panel would read as "nothing happened" rather than
 * "this program legitimately printed nothing".
 */
function appendRunEmptyNote(panel) {
  const body = runBodyOf(panel);
  if (body.querySelector(".run-empty")) return;
  const note = document.createElement("span");
  note.className = "run-empty";
  note.textContent = "No output";
  body.appendChild(note);
}

function appendRunMeta(panel, outcome) {
  const head = runHeadOf(panel);
  head.querySelector(".run-meta")?.remove();
  const meta = document.createElement("span");
  meta.className = `run-meta${outcome.ok ? "" : " run-meta-failed"}`;
  let text;
  if (outcome.stopped) {
    text = "Stopped";
  } else if (outcome.ok) {
    text =
      outcome.durationMs != null && outcome.durationMs < 100
        ? "Done in <0.1s"
        : outcome.durationMs != null
          ? `Done in ${(outcome.durationMs / 1000).toFixed(1)}s`
          : "Done";
  } else {
    text = "Failed";
  }
  // Provided-input accounting: how many of the supplied lines the
  // program actually consumed (or that it ran out).
  if (typeof outcome.stdinTotal === "number") {
    const used = outcome.stdinConsumed ?? 0;
    text +=
      outcome.stdinExhausted && !outcome.ok
        ? outcome.stdinTotal > 0
          ? ` · ran out of input (${used}/${outcome.stdinTotal} lines)`
          : " · ran out of input"
        : ` · ${used} of ${outcome.stdinTotal} input lines used`;
  }
  meta.textContent = text;
  head.appendChild(meta);
}

/**
 * Run or stop the code in this block. While a session is active the run
 * button acts as a stop button (terminating the worker — the only way to
 * interrupt an infinite loop).
 * @param {HTMLElement} pre
 */
export async function handleRunAction(pre) {
  if (!isRunnableCodeBlock(pre)) return;
  const runId = ensureRunId(pre);

  const active = activeSessions.get(runId);
  if (active) {
    active.stop();
    return;
  }

  const lang = normalizeCodeLanguage(languageOf(pre));
  const code = currentCodeSource(pre);
  const button = pre.querySelector(".code-run-button");

  // Provided stdin: seeded blocks execute immediately (their code is
  // locked, so the seed always matches). Unseeded input blocks prompt
  // first — the first Run click for a given source reveals the panel
  // and binds its lines to that source instead of executing; changing
  // the code clears and unbinds them (see syncInputPanelToSource).
  let stdinLines = [];
  if (hasStdinSeed(pre) || needsStdin(lang, code)) {
    const inputPanel = ensureInputPanel(pre);
    const state = inputSessions.get(inputPanel);
    const cleared = syncInputPanelToSource(inputPanel, code);
    if (state.sourceForLines !== code) {
      state.sourceForLines = code;
      const gatePanel = ensureOutputPanel(pre);
      gatePanel.replaceChildren();
      buildRunChrome(gatePanel);
      if (isStageCodeBlock(pre)) clearStage(ensureStagePanel(pre));
      panelStatus(
        gatePanel,
        cleared === "cleared"
          ? "Code changed. Enter new input lines, then press Run again"
          : "Enter the input lines, then press Run again",
      );
      toggleInputPanel(inputPanel, true);
      inputPanel.querySelector(".code-input-area")?.focus();
      return;
    }
    stdinLines = inputLinesOf(inputPanel);
  } else {
    // The code no longer reads input: keep a leftover panel only when
    // its lines are still bound to this exact source (a program whose
    // stdin read detection misses), otherwise it would mislead.
    const leftover = inputPanelFor(pre);
    const leftoverState = leftover ? inputSessions.get(leftover) : null;
    const leftoverLines = leftover ? inputLinesOf(leftover) : [];
    if (leftover && leftoverState?.sourceForLines === code && leftoverLines.length) {
      stdinLines = leftoverLines;
    } else if (leftover) {
      inputSessions.delete(leftover);
      leftover.remove();
    }
  }

  const panel = ensureOutputPanel(pre);
  panel.replaceChildren();
  buildRunChrome(panel);
  // Stage blocks draw instead of (as well as) printing: ensure the stage
  // sits between code and output, and wipe the previous drawing now —
  // the replay replaces it when this run's ops arrive.
  const stage = isStageCodeBlock(pre);
  const stagePanel = stage ? ensureStagePanel(pre) : null;
  if (stagePanel) clearStage(stagePanel);

  // The worker reports the real "Loading Python runtime…" status on a cold
  // start; a prewarmed runtime goes straight to output, so stay neutral.
  panelStatus(panel, "Running…");
  setRunButtonRunning(button, true);

  let runner;
  try {
    runner = await loadRunner();
  } catch {
    setRunButtonRunning(button, false);
    panelStatus(panel, null);
    appendRunOutput(panel, "stderr", "Could not load the code runner.\n");
    return;
  }

  let sawOutput = false;
  const handle = runner.runCode({
    lang,
    code,
    stage,
    stdinLines,
    onStatus: (message) => panelStatus(panel, message),
    onOutput: (stream, text) => {
      sawOutput = true;
      appendRunOutput(panel, stream, text);
    },
    onDone: (outcome) => {
      activeSessions.delete(runId);
      setRunButtonRunning(button, false);
      // A run that produced no output never cleared the status line
      // (only output chunks do), so drop it before the outcome meta.
      panelStatus(panel, null);
      // Stage runs draw instead of printing; a drawing with no stdout is
      // not "no output" — the stage is right there showing it.
      if (outcome.ok && !outcome.stopped && !sawOutput && !stage) {
        appendRunEmptyNote(panel);
      }
      appendRunMeta(panel, outcome);
      if (outcome.stdinExhausted && !outcome.ok && !outcome.stopped) {
        appendRunOutput(
          panel,
          "stderr",
          "Ran out of provided input lines. Add one line per input() call and run again.\n",
        );
      }
      if (outcome.stdinExhausted && !outcome.stopped && !outcome.stdinTotal) {
        // The program read stdin in a way detection misses: offer the
        // panel now, bound to this source, so lines can be entered and
        // reused on the next run.
        const inputPanel = ensureInputPanel(pre);
        const state = inputSessions.get(inputPanel);
        if (state) state.sourceForLines = code;
        toggleInputPanel(inputPanel, true);
      }
      if (stagePanel && outcome.ops?.length) {
        playTurtleOps(stagePanel, outcome.ops);
        if (outcome.ops.length >= 10000) {
          appendRunOutput(
            panel,
            "stderr",
            "Drawing stopped at the 10,000-operation limit.\n",
          );
        }
      }
    },
  });
  activeSessions.set(runId, handle);
}

/**
 * Stop a block's session and drop its output panel. Used when an edit
 * replaced the pre the panel belonged to, or a section is torn down.
 * @param {string} runId
 */
export function discardRunPanel(runId) {
  activeSessions.get(runId)?.stop();
  activeSessions.delete(runId);
  document
    .querySelectorAll(`.code-run-output[data-run-for="${runId}"]`)
    .forEach((panel) => panel.remove());
  document
    .querySelectorAll(`.turtle-stage[data-stage-for="${runId}"]`)
    .forEach((panel) => {
      cancelTurtleReplay(panel);
      panel.remove();
    });
  document
    .querySelectorAll(`.code-input-panel[data-run-for="${runId}"]`)
    .forEach((panel) => {
      inputSessions.delete(panel);
      panel.remove();
    });
}

/** Stop every active session (full re-renders leave nothing to write to). */
export function discardAllRunSessions() {
  for (const handle of activeSessions.values()) handle.stop();
  activeSessions.clear();
}

// ---- Turtle stage ----

const SVG_NS = "http://www.w3.org/2000/svg";
const STAGE_VIEWBOX = "-320 -200 640 400";
const TURTLE_REPLAY_BUDGET_MS = 4000;

function cancelTurtleReplay(panel) {
  for (const timer of panel._turtleTimers ?? []) clearTimeout(timer);
  panel._turtleTimers = [];
}

function clearStage(panel) {
  if (!panel) return;
  cancelTurtleReplay(panel);
  panel.querySelector(".turtle-drawings")?.replaceChildren();
  panel.classList.remove("has-drawing");
}

/**
 * Find or create the drawing stage for this pre, inserted right after
 * it (before the run-output panel). Segments are SVG paths, so a
 * finished drawing survives the presentation popup's cloneNode
 * transfer and prints — unlike a canvas bitmap.
 * @param {HTMLElement} pre
 * @returns {HTMLElement}
 */
export function ensureStagePanel(pre) {
  const runId = ensureRunId(pre);
  let panel = document.querySelector(`.turtle-stage[data-stage-for="${runId}"]`);
  if (!panel) {
    panel = document.createElement("div");
    panel.className = "turtle-stage";
    panel.setAttribute("data-stage-for", runId);
    panel.setAttribute("role", "region");
    panel.setAttribute("aria-label", "Drawing stage");

    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", STAGE_VIEWBOX);
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", "Turtle drawing");
    // Dashed axes through the origin so goto(x, y) has a home reference.
    const origin = document.createElementNS(SVG_NS, "g");
    origin.classList.add("turtle-origin");
    origin.setAttribute("stroke", "currentColor");
    origin.setAttribute("stroke-width", "1");
    origin.setAttribute("stroke-dasharray", "3 5");
    origin.setAttribute("opacity", "0.4");
    for (const d of ["M -320 0 H 320", "M 0 -200 V 200"]) {
      const axis = document.createElementNS(SVG_NS, "path");
      axis.setAttribute("d", d);
      axis.setAttribute("fill", "none");
      origin.appendChild(axis);
    }
    const drawings = document.createElementNS(SVG_NS, "g");
    drawings.classList.add("turtle-drawings");
    svg.append(origin, drawings);

    const hint = document.createElement("p");
    hint.className = "turtle-stage__hint";
    hint.textContent = "Press Run to draw.";
    panel.append(svg, hint);
  }
  if (panel.previousElementSibling !== pre) {
    pre.after(panel);
  }
  return panel;
}

function round2(value) {
  const rounded = Math.round(value * 100) / 100;
  return rounded === 0 ? 0 : rounded; // normalize -0 from trig round-trips
}

/**
 * Reduce recorded turtle ops to a replay timeline: drawable segments
 * (with the delay before each, scaled by distance/speed) and pauses
 * for turns and pen-up travel. Pose starts at the origin facing east;
 * turtle's y-up coordinates map to SVG's y-down by negation.
 * @param {unknown[]} ops - [name, ...args] tuples from the worker stub
 * @returns {Array<object>} timeline events
 */
export function computeTurtleTimeline(ops) {
  const events = [];
  let x = 0;
  let y = 0;
  let heading = 0; // degrees, mathematical (CCW positive, east = 0)
  let pen = true;
  let stroke = "currentColor";
  let width = 2;
  let speed = 1;
  let segmentCount = 0;

  const moveDuration = (dist) =>
    Math.min(Math.max(Math.abs(dist) * 1.4, 24), 420) / speed;
  const turnDuration = (angle) => Math.min(Math.abs(angle) * 0.9, 360) / speed;

  function travelTo(nx, ny) {
    const dist = Math.hypot(nx - x, ny - y);
    if (dist > 0) {
      if (pen) {
        // Cap at push time, not loop-top: later ops (a clear) must still
        // process so the count can reset and drawing can resume.
        if (segmentCount <= 10000) {
          segmentCount += 1;
          events.push({
            x1: round2(x),
            y1: round2(y),
            x2: round2(nx),
            y2: round2(ny),
            stroke,
            width,
            durationMs: moveDuration(dist),
          });
        }
      } else {
        events.push({ pause: true, durationMs: moveDuration(dist) });
      }
    }
    x = nx;
    y = ny;
  }

  for (const op of Array.isArray(ops) ? ops : []) {
    if (!Array.isArray(op)) continue;
    const [name, a, b, c, d] = op;
    const rad = (deg) => (deg * Math.PI) / 180;
    switch (name) {
      case "forward": {
        const d = Number(a) || 0;
        travelTo(x + Math.cos(rad(heading)) * d, y - Math.sin(rad(heading)) * d);
        break;
      }
      case "back": {
        const d = Number(a) || 0;
        travelTo(x - Math.cos(rad(heading)) * d, y + Math.sin(rad(heading)) * d);
        break;
      }
      case "right":
        heading -= Number(a) || 0;
        events.push({ pause: true, durationMs: turnDuration(Number(a) || 0) });
        break;
      case "left":
        heading += Number(a) || 0;
        events.push({ pause: true, durationMs: turnDuration(Number(a) || 0) });
        break;
      case "penup":
        pen = false;
        break;
      case "pendown":
        pen = true;
        break;
      case "color":
        if (typeof a === "string" && a) stroke = a;
        break;
      case "width": {
        const w = Number(a);
        if (Number.isFinite(w) && w > 0) width = w;
        break;
      }
      case "goto":
        travelTo(Number(a) || 0, -(Number(b) || 0));
        break;
      case "home":
        travelTo(0, 0);
        heading = 0;
        break;
      case "dot":
        events.push({
          dot: {
            cx: round2(Number(a) || 0),
            cy: round2(-(Number(b) || 0)),
            r: round2(Math.max((Number(c) || 2) / 2, 0.5)),
            fill: typeof d === "string" && d ? d : "currentColor",
          },
          durationMs: Math.round(40 / speed),
        });
        break;
      case "clear":
        // Turtle semantics: the picture goes, the turtle stays put.
        events.length = 0;
        segmentCount = 0;
        break;
      case "speed": {
        const s = Number(a);
        if (Number.isFinite(s) && s > 0) speed = Math.min(Math.max(s, 0.25), 4);
        break;
      }
      default:
        break;
    }
  }
  // Bound the whole replay: the natural durations sum to ~11s for the
  // shipped spiral, which reads as broken in a classroom. Scale every
  // duration down proportionally so even huge drawings finish in budget.
  const totalMs = events.reduce((sum, event) => sum + event.durationMs, 0);
  if (totalMs > TURTLE_REPLAY_BUDGET_MS) {
    const scale = TURTLE_REPLAY_BUDGET_MS / totalMs;
    for (const event of events) {
      // Floor, not round: per-event rounding could sum past the budget.
      event.durationMs = Math.floor(event.durationMs * scale);
    }
  }
  return events;
}

/**
 * Replay recorded ops onto the stage as SVG segments, each appearing
 * after its timeline delay. A new replay cancels the previous one.
 * @param {HTMLElement} panel - from ensureStagePanel
 * @param {unknown[]} ops
 */
export function playTurtleOps(panel, ops) {
  if (!panel) return;
  const layer = panel.querySelector(".turtle-drawings");
  if (!layer) return;
  cancelTurtleReplay(panel);
  layer.replaceChildren();
  panel.classList.remove("has-drawing");

  const reduceMotion =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  let delay = 0;
  for (const event of computeTurtleTimeline(ops)) {
    if (event.pause) {
      delay += event.durationMs;
      continue;
    }
    if (event.dot) {
      const drawDot = () => {
        const circle = document.createElementNS(SVG_NS, "circle");
        circle.setAttribute("cx", String(event.dot.cx));
        circle.setAttribute("cy", String(event.dot.cy));
        circle.setAttribute("r", String(event.dot.r));
        circle.setAttribute("fill", event.dot.fill);
        layer.appendChild(circle);
        panel.classList.add("has-drawing");
      };
      if (reduceMotion) drawDot();
      else panel._turtleTimers.push(setTimeout(drawDot, delay));
      delay += event.durationMs;
      continue;
    }
    const draw = () => {
      const path = document.createElementNS(SVG_NS, "path");
      path.setAttribute("d", `M ${event.x1} ${event.y1} L ${event.x2} ${event.y2}`);
      path.setAttribute("stroke", event.stroke);
      path.setAttribute("stroke-width", String(event.width));
      path.setAttribute("stroke-linecap", "round");
      path.setAttribute("fill", "none");
      layer.appendChild(path);
      panel.classList.add("has-drawing");
    };
    if (reduceMotion) draw();
    else panel._turtleTimers.push(setTimeout(draw, delay));
    delay += event.durationMs;
  }
}

export function createRunButton() {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "code-run-button";
  button.setAttribute("aria-label", "Run code");
  button.setAttribute("title", "Run");

  const playIcon = icon("play", { size: "sm" });
  if (playIcon) button.appendChild(playIcon);

  button.addEventListener("click", (e) => {
    e.preventDefault();
    // Resolve at click time: the re-highlight swap moves this button onto a
    // fresh <pre>, so the one it was created for may already be detached.
    const current = button.closest("pre");
    if (current) handleRunAction(current);
  });
  return button;
}

// ---- Edit / reset mode ----

const editSessions = new WeakMap(); // pre → session

/**
 * When a highlighter is registered (main app; the export runtime ships no
 * Shiki), edit mode overlays Shiki tokens under the textarea's transparent
 * text. Without one, editing falls back to plain text.
 */
let editHighlighter = null;
export function setEditHighlighter(highlight) {
  editHighlighter = highlight;
}

export function isEditing(pre) {
  return editSessions.has(pre);
}

/**
 * The code Run and Copy should act on: the reader's live draft while the
 * block is in edit mode, the pristine fence source otherwise.
 * @param {HTMLElement} pre
 * @returns {string}
 */
export function currentCodeSource(pre) {
  const session = editSessions.get(pre);
  if (session) return session.textarea.value;
  return (
    pre?.getAttribute("data-source") ??
    pre?.querySelector(":scope > code")?.textContent ??
    ""
  );
}

function setEditButtonReset(button, editing) {
  if (!button) return;
  const svg = button.querySelector("svg");
  if (svg) svg.remove();
  const next = icon(editing ? "reload" : "edit", { size: "sm" });
  if (next) button.appendChild(next);
  button.setAttribute("aria-label", editing ? "Reset code" : "Edit code");
  button.setAttribute("title", editing ? "Reset" : "Edit");
}

/**
 * Textareas don't grow with their content, so track it on every input. The
 * second pass compensates for the horizontal scrollbar: where it takes real
 * layout space (non-overlay scrollbars), a height of scrollHeight would
 * otherwise clip the last line behind it. With allowShrink, the collapse-
 * and-measure pass runs (three forced layouts on a full page); insertion
 * input types skip it because they can only grow or keep the height.
 */
function autosizeEditArea(textarea, { allowShrink = true } = {}) {
  if (allowShrink) textarea.style.height = "auto";
  const target = textarea.scrollHeight;
  if (!allowShrink && target <= textarea.clientHeight) return;
  textarea.style.height = `${target}px`;
  const overflow = textarea.scrollHeight - textarea.clientHeight;
  if (overflow > 0) textarea.style.height = `${target + overflow}px`;
}

const EDIT_HIGHLIGHT_THROTTLE_MS = 100;

/**
 * Re-render the token layer from the draft. The render itself runs on the
 * main thread, so sustained typing is throttled — but a keystroke after an
 * idle period renders immediately (the draft text is transparent, so every
 * millisecond of delay is a millisecond the reader's newest characters are
 * invisible), and anything typed mid-render queues one trailing pass.
 */
function scheduleEditHighlight(pre) {
  const session = editSessions.get(pre);
  if (!session?.highlight) return;
  if (session.highlightBusy) {
    session.highlightQueued = true;
    return;
  }
  const elapsed = Date.now() - session.lastHighlightAt;
  if (elapsed >= EDIT_HIGHLIGHT_THROTTLE_MS) {
    runEditHighlight(pre, session);
    return;
  }
  clearTimeout(session.highlightTimer);
  session.highlightTimer = setTimeout(
    () => runEditHighlight(pre, session),
    EDIT_HIGHLIGHT_THROTTLE_MS - elapsed,
  );
}

async function runEditHighlight(pre, session) {
  session.highlightBusy = true;
  session.lastHighlightAt = Date.now();
  clearTimeout(session.highlightTimer);
  const draft = session.textarea.value;
  let html = null;
  try {
    html = await editHighlighter(draft, languageOf(pre));
  } catch {
    html = null;
  }
  session.highlightBusy = false;
  if (editSessions.get(pre) !== session) return;
  if (html) {
    const temp = document.createElement("template");
    temp.innerHTML = html;
    const shikiPre = temp.content.querySelector("pre");
    if (shikiPre) {
      session.stack.classList.remove("is-plain");
      session.highlight.replaceChildren(shikiPre);
      syncEditScroll(session);
    } else {
      session.stack.classList.add("is-plain");
    }
  } else {
    // No tokens for this draft (or the language): keep the draft readable.
    session.stack.classList.add("is-plain");
  }
  if (session.highlightQueued) {
    session.highlightQueued = false;
    runEditHighlight(pre, session);
  }
}

function syncEditScroll(session) {
  session.highlight.scrollLeft = session.textarea.scrollLeft;
  session.highlight.scrollTop = session.textarea.scrollTop;
}

// Insertions can only grow the draft (or keep it), so the expensive
// collapse-and-measure autosize pass is reserved for deletions and other
// inputs that can shrink it.
const GROW_ONLY_INPUT_TYPES = new Set([
  "insertText",
  "insertCompositionText",
  "insertFromPaste",
  "insertFromDrop",
  "insertLineBreak",
  "insertParagraph",
]);

function wireEditArea(pre, session) {
  const { textarea } = session;
  textarea.addEventListener("input", (e) => {
    autosizeEditArea(textarea, {
      allowShrink: !GROW_ONLY_INPUT_TYPES.has(e.inputType),
    });
    scheduleEditHighlight(pre);
    // Provided lines belong to one exact source; editing the draft
    // unbinds (clears) them instead of leaving them looking applicable.
    syncInputPanelToSource(inputPanelFor(pre), textarea.value);
  });
  textarea.addEventListener("scroll", () => syncEditScroll(session));
  textarea.addEventListener("keydown", (e) => {
    if (e.key !== "Tab" || e.shiftKey) return;
    e.preventDefault();
    const { selectionStart, selectionEnd, value } = textarea;
    textarea.value = `${value.slice(0, selectionStart)}  ${value.slice(selectionEnd)}`;
    textarea.selectionStart = textarea.selectionEnd = selectionStart + 2;
    autosizeEditArea(textarea);
    scheduleEditHighlight(pre);
    syncInputPanelToSource(inputPanelFor(pre), textarea.value);
  });
}

export function enterEditMode(pre, { initialValue } = {}) {
  // Seeded blocks are fixed worked examples: their code stays pristine
  // so the author's example input always matches it. The input lines
  // themselves remain editable in the provided-input panel.
  if (hasStdinSeed(pre)) return;
  if (!isRunnableCodeBlock(pre) || editSessions.has(pre)) return;
  const codeEl = pre.querySelector(":scope > code");
  if (!codeEl) return;

  const textarea = document.createElement("textarea");
  textarea.className = "code-edit-area";
  textarea.value = initialValue ?? currentCodeSource(pre);
  textarea.setAttribute("spellcheck", "false");
  textarea.setAttribute("autocapitalize", "off");
  textarea.setAttribute("autocomplete", "off");
  textarea.setAttribute("autocorrect", "off");
  textarea.setAttribute("wrap", "off");
  textarea.setAttribute("aria-label", "Edit code");

  const session = {
    textarea,
    stack: null,
    highlight: null,
    highlightTimer: 0,
    highlightBusy: false,
    highlightQueued: false,
    lastHighlightAt: 0,
  };

  if (editHighlighter) {
    // Overlay editor: a Shiki token layer sits under the textarea's
    // transparent text; typing re-highlights the draft (see scheduleEditHighlight).
    const stack = document.createElement("div");
    stack.className = "code-edit-stack";
    const highlight = document.createElement("div");
    highlight.className = "code-edit-highlight";
    highlight.setAttribute("aria-hidden", "true");
    stack.appendChild(highlight);
    stack.appendChild(textarea);
    pre.appendChild(stack);
    session.stack = stack;
    session.highlight = highlight;
  } else {
    pre.appendChild(textarea);
  }

  wireEditArea(pre, session);
  pre.classList.add("is-editing");
  editSessions.set(pre, session);
  setEditButtonReset(pre.querySelector(".code-edit-button"), true);
  autosizeEditArea(textarea);
  if (session.highlight) scheduleEditHighlight(pre);
  textarea.focus();
}

export function exitEditMode(pre) {
  const session = editSessions.get(pre);
  if (!session) return;
  editSessions.delete(pre);
  clearTimeout(session.highlightTimer);
  session.stack?.remove();
  session.textarea.remove();
  pre.classList.remove("is-editing");
  setEditButtonReset(pre.querySelector(".code-edit-button"), false);
}

/**
 * Toggle the block's edit mode. The highlighted <code> stays in the DOM but
 * is hidden while editing (CSS), so the original markup survives and Reset
 * is a plain restore — no re-highlight needed.
 * @param {HTMLElement} pre
 */
export function handleEditAction(pre) {
  if (!isRunnableCodeBlock(pre)) return;
  if (editSessions.has(pre)) exitEditMode(pre);
  else enterEditMode(pre);
}

export function createEditButton(pre) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "code-edit-button";

  // A button created for a pre that is already editing (the re-highlight
  // swap re-opens the editor before buttons are re-added) must reflect it.
  // setEditButtonReset also installs the icon.
  setEditButtonReset(button, isEditing(pre));

  button.addEventListener("click", (e) => {
    e.preventDefault();
    // Resolve at click time — see the note in createRunButton.
    const current = button.closest("pre");
    if (current) handleEditAction(current);
  });
  return button;
}

// Pure DOM transforms exported for unit testing.
export const __test = {
  isRunnableCodeBlock,
  isStageCodeBlock,
  ensureOutputPanel,
  ensureStagePanel,
  ensureInputPanel,
  toggleInputPanel,
  stdinSeedLines,
  needsStdin,
  computeTurtleTimeline,
  playTurtleOps,
  appendRunOutput,
  panelStatus,
  appendRunMeta,
};
