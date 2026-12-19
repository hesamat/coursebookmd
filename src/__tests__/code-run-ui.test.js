import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { attachMediaZoom } from "../core/media-zoom.js";

// jsdom implements neither `inert` nor its reflection (same shim as
// media-zoom.test.js); the stage-zoom test below opens the overlay.
if (!("inert" in window.HTMLElement.prototype)) {
  Object.defineProperty(window.HTMLElement.prototype, "inert", {
    configurable: true,
    writable: true,
    value: false,
  });
}
import {
  createEditButton,
  isRunnableCodeBlock,
  ensureOutputPanel,
  appendRunOutput,
  handleRunAction,
  handleEditAction,
  isEditing,
  discardRunPanel,
  schedulePythonWarm,
  setEditHighlighter,
  _overrideRunnerForTests,
  __test,
} from "../renderer/code-run-ui.js";

const {
  panelStatus,
  appendRunMeta,
  isStageCodeBlock,
  ensureStagePanel,
  ensureInputPanel,
  toggleInputPanel,
  stdinSeedLines,
  needsStdin,
  computeTurtleTimeline,
  playTurtleOps,
} = __test;

function makePre(lang, source, info = "") {
  const container = document.createElement("div");
  container.innerHTML = `<pre data-lang="${lang}"${
    info ? ` data-info="${info.replace(/"/g, "&quot;")}"` : ""
  }><code class="language-${lang}">${source}</code></pre>`;
  return container.firstElementChild;
}

// Fake runner module: captures runCode options so tests can drive onDone
// and inspect what the UI submitted, without touching the real worker.
function makeFakeRunner() {
  const calls = [];
  const runCode = vi.fn((opts) => {
    const handle = {
      stop: vi.fn(() => opts.onDone({ ok: false, stopped: true })),
    };
    calls.push({ opts, handle });
    return handle;
  });
  return { runCode, calls };
}

describe("isRunnableCodeBlock", () => {
  it("accepts python and javascript fences marked with run, including aliases", () => {
    expect(isRunnableCodeBlock(makePre("python", "x = 1", "run"))).toBe(true);
    expect(isRunnableCodeBlock(makePre("py", "x = 1", "run"))).toBe(true);
    expect(isRunnableCodeBlock(makePre("javascript", "let x;", "run"))).toBe(true);
    expect(isRunnableCodeBlock(makePre("js", "let x;", "run"))).toBe(true);
  });

  it("rejects blocks without the run opt-in", () => {
    expect(isRunnableCodeBlock(makePre("python", "x = 1"))).toBe(false);
    expect(isRunnableCodeBlock(makePre("javascript", "let x;", ""))).toBe(false);
    expect(isRunnableCodeBlock(makePre("python", "x = 1", 'caption="demo"'))).toBe(false);
  });

  it("rejects other languages", () => {
    expect(isRunnableCodeBlock(makePre("bash", "ls", "run"))).toBe(false);
    expect(isRunnableCodeBlock(makePre("text", "hello", "run"))).toBe(false);
    expect(isRunnableCodeBlock(makePre("markdown", "# hi", "run"))).toBe(false);
  });

  it("does not match run as a substring of another flag", () => {
    expect(isRunnableCodeBlock(makePre("python", "x = 1", "norun"))).toBe(false);
  });

  it("does not read flags out of option values", () => {
    expect(isRunnableCodeBlock(makePre("python", "x = 1", 'stdin="run"'))).toBe(false);
    const both = makePre("python", "x = 1", 'run stdin="stage"');
    expect(isRunnableCodeBlock(both)).toBe(true);
    expect(isStageCodeBlock(both)).toBe(false);
  });

  it("rejects empty and diagram blocks", () => {
    expect(isRunnableCodeBlock(makePre("python", "   ", "run"))).toBe(false);
    const wrap = document.createElement("div");
    wrap.className = "d2-diagram";
    wrap.innerHTML =
      '<pre data-lang="python" data-info="run"><code class="language-python">x = 1</code></pre>';
    expect(isRunnableCodeBlock(wrap.firstElementChild)).toBe(false);
  });
});

describe("ensureOutputPanel", () => {
  it("creates a panel after the pre and pairs it via data attributes", () => {
    const pre = makePre("python", "x = 1");
    document.body.appendChild(pre);
    const panel = ensureOutputPanel(pre);
    expect(panel.className).toBe("code-run-output");
    expect(panel.previousElementSibling).toBe(pre);
    const runId = pre.getAttribute("data-run-id");
    expect(runId).toBeTruthy();
    expect(panel.getAttribute("data-run-for")).toBe(runId);
  });

  it("reuses the existing panel for the same pre", () => {
    const pre = makePre("python", "x = 1");
    document.body.appendChild(pre);
    const first = ensureOutputPanel(pre);
    expect(ensureOutputPanel(pre)).toBe(first);
  });
});

describe("output helpers", () => {
  it("appendRunOutput tags streams and clears a pending status", () => {
    const panel = document.createElement("div");
    panelStatus(panel, "Loading…");
    appendRunOutput(panel, "stdout", "hi\n");
    appendRunOutput(panel, "stderr", "boom\n");
    expect(panel.querySelector(".run-status")).toBeNull();
    expect(panel.querySelector(".run-stdout").textContent).toBe("hi\n");
    expect(panel.querySelector(".run-stderr").textContent).toBe("boom\n");
  });

  it("panelStatus creates, updates, and removes the status line", () => {
    const panel = document.createElement("div");
    panelStatus(panel, "one");
    expect(panel.querySelector(".run-status").textContent).toBe("one");
    panelStatus(panel, "two");
    expect(panel.querySelector(".run-status").textContent).toBe("two");
    panelStatus(panel, null);
    expect(panel.querySelector(".run-status")).toBeNull();
  });

  it("appendRunMeta summarizes the outcome in the header row", () => {
    const panel = document.createElement("div");
    appendRunMeta(panel, { ok: true, durationMs: 400 });
    expect(panel.querySelector(".run-meta").textContent).toBe("Done in 0.4s");
    appendRunMeta(panel, { ok: true });
    expect(panel.querySelector(".run-meta").textContent).toBe("Done");
    appendRunMeta(panel, { ok: false, stopped: true });
    expect(panel.querySelector(".run-meta").textContent).toBe("Stopped");
    appendRunMeta(panel, { ok: false });
    expect(panel.querySelector(".run-meta").textContent).toBe("Failed");
    expect(panel.querySelector(".run-meta").className).toContain("run-meta-failed");
  });

  it("ensureOutputPanel builds a header and a body", () => {
    const pre = makePre("python", "x = 1");
    document.body.appendChild(pre);
    const panel = ensureOutputPanel(pre);
    expect(panel.querySelector(".run-head .run-label").textContent).toBe("Output");
    expect(panel.querySelector(".run-body")).not.toBeNull();
  });
});

describe("handleRunAction", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("runs a block, flips the button into stop state, and finishes cleanly", async () => {
    const fake = makeFakeRunner();
    _overrideRunnerForTests(fake);

    const pre = makePre("python", "print('hi')", "run");
    const button = document.createElement("button");
    button.className = "code-run-button";
    pre.appendChild(button);
    document.body.appendChild(pre);

    await handleRunAction(pre);

    expect(fake.calls.length).toBe(1);
    expect(fake.calls[0].opts.lang).toBe("python");
    expect(fake.calls[0].opts.code).toBe("print('hi')");
    expect(button.classList.contains("is-running")).toBe(true);

    const panel = document.querySelector(".code-run-output");
    expect(panel).not.toBeNull();
    expect(panel.querySelector(".run-status").textContent).toBe("Running…");

    fake.calls[0].opts.onOutput("stdout", "hi\n");
    fake.calls[0].opts.onDone({ ok: true, durationMs: 250 });
    expect(button.classList.contains("is-running")).toBe(false);
    expect(panel.querySelector(".run-status")).toBeNull();
    expect(panel.querySelector(".run-stdout").textContent).toBe("hi\n");
    expect(panel.querySelector(".run-meta").textContent).toBe("Done in 0.3s");

    // The completed session is gone: a fresh click starts a new run.
    await handleRunAction(pre);
    expect(fake.calls.length).toBe(2);
  });

  it("clears the status line and notes the absence of output", async () => {
    const fake = makeFakeRunner();
    _overrideRunnerForTests(fake);

    const pre = makePre("python", "x = 1", "run");
    document.body.appendChild(pre);

    await handleRunAction(pre);
    expect(document.querySelector(".code-run-output .run-status").textContent).toBe(
      "Running…",
    );

    fake.calls[0].opts.onDone({ ok: true, durationMs: 40 });
    expect(document.querySelector(".code-run-output .run-status")).toBeNull();
    expect(document.querySelector(".code-run-output .run-meta").textContent).toBe(
      "Done in <0.1s",
    );
    expect(document.querySelector(".code-run-output .run-empty").textContent).toBe(
      "No output",
    );
  });

  it("does not add the no-output note when the run produced output", async () => {
    const fake = makeFakeRunner();
    _overrideRunnerForTests(fake);

    const pre = makePre("python", "print('hi')", "run");
    document.body.appendChild(pre);

    await handleRunAction(pre);
    fake.calls[0].opts.onOutput("stdout", "hi\n");
    fake.calls[0].opts.onDone({ ok: true, durationMs: 40 });

    expect(document.querySelector(".code-run-output .run-empty")).toBeNull();
    expect(document.querySelector(".code-run-output .run-stdout").textContent).toBe(
      "hi\n",
    );
  });

  it("acts as a stop button while a session is active", async () => {
    const fake = makeFakeRunner();
    _overrideRunnerForTests(fake);

    const pre = makePre("javascript", "console.log(1)", "run");
    document.body.appendChild(pre);
    await handleRunAction(pre);
    await handleRunAction(pre);

    expect(fake.calls.length).toBe(1);
    expect(fake.calls[0].handle.stop).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".code-run-output .run-meta").textContent).toBe(
      "Stopped",
    );
  });

  it("does nothing for blocks without the run opt-in", async () => {
    const fake = makeFakeRunner();
    _overrideRunnerForTests(fake);
    const pre = makePre("python", "x = 1");
    document.body.appendChild(pre);
    await handleRunAction(pre);
    expect(fake.runCode).not.toHaveBeenCalled();
    expect(document.querySelector(".code-run-output")).toBeNull();
  });

  it("discardRunPanel stops the session and removes the panel", async () => {
    const fake = makeFakeRunner();
    _overrideRunnerForTests(fake);
    const pre = makePre("python", "x = 1", "run");
    document.body.appendChild(pre);
    await handleRunAction(pre);
    const panel = document.querySelector(".code-run-output");

    discardRunPanel(pre.getAttribute("data-run-id"));

    expect(fake.calls[0].handle.stop).toHaveBeenCalledTimes(1);
    expect(panel.isConnected).toBe(false);
  });
});

describe("provided stdin", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("parses stdin seeds with literal \\n separators", () => {
    expect(stdinSeedLines(makePre("python", "x", 'run stdin="Ada\\n42"'))).toEqual([
      "Ada",
      "42",
    ]);
    expect(stdinSeedLines(makePre("python", "x", "run stdin='a\\nb'"))).toEqual([
      "a",
      "b",
    ]);
    expect(stdinSeedLines(makePre("python", "x", "run"))).toBeNull();
    expect(needsStdin("python", 'name = input("? ")')).toBe(true);
    expect(needsStdin("python", "from sys import stdin; stdin.readline()")).toBe(true);
    expect(needsStdin("python", "print(1)")).toBe(false);
    expect(needsStdin("javascript", "prompt('?')")).toBe(true);
  });

  it("seeded blocks show the seed, execute on first click, and reject edit mode", async () => {
    const fake = makeFakeRunner();
    _overrideRunnerForTests(fake);
    const pre = makePre("python", 'name = input("Name? ")', 'run stdin="Ada\\n42"');
    const editButton = document.createElement("button");
    editButton.className = "code-edit-button";
    pre.appendChild(editButton);
    document.body.appendChild(pre);

    const inputPanel = ensureInputPanel(pre);
    expect(inputPanel.parentElement).toBe(pre);
    expect(pre.firstElementChild).toBe(inputPanel);
    // Collapsed by default: a slim summary bar, expanded on demand.
    expect(inputPanel.classList.contains("is-collapsed")).toBe(true);
    expect(inputPanel.querySelector(".input-toggle").getAttribute("aria-expanded")).toBe(
      "false",
    );
    expect(inputPanel.querySelector(".input-count").textContent).toBe("2 lines");
    expect(inputPanel.querySelector(".code-input-area").value).toBe("Ada\n42");
    inputPanel.querySelector(".input-toggle").click();
    expect(inputPanel.classList.contains("is-collapsed")).toBe(false);
    expect(toggleInputPanel(inputPanel)).toBe(false);
    expect(inputPanel.classList.contains("is-collapsed")).toBe(true);
    expect(toggleInputPanel(inputPanel, true)).toBe(true);
    expect(inputPanel.classList.contains("is-collapsed")).toBe(false);
    expect(inputPanel.querySelector(".input-hint").textContent).toBe(
      "One line per input() call.",
    );

    await handleEditAction(pre);
    expect(isEditing(pre)).toBe(false);
    expect(pre.querySelector(".code-edit-area")).toBeNull();

    // First click executes: seeded code is locked, so the seed is trusted.
    await handleRunAction(pre);
    expect(fake.calls.length).toBe(1);
    expect(fake.calls[0].opts.stdinLines).toEqual(["Ada", "42"]);

    fake.calls[0].opts.onDone({
      ok: true,
      durationMs: 40,
      stdinConsumed: 2,
      stdinTotal: 2,
    });
    expect(document.querySelector(".run-meta").textContent).toContain(
      "2 of 2 input lines used",
    );

    discardRunPanel(pre.getAttribute("data-run-id"));
    expect(inputPanel.isConnected).toBe(false);
  });

  it("unseeded input blocks prompt first instead of executing", async () => {
    const fake = makeFakeRunner();
    _overrideRunnerForTests(fake);
    const pre = makePre("python", 'name = input("Name? ")', "run");
    document.body.appendChild(pre);

    await handleRunAction(pre);
    expect(fake.calls.length).toBe(0);
    const area = document.querySelector(".code-input-area");
    expect(area).not.toBeNull();
    // The gate auto-expands the disclosure so the lines can be entered.
    expect(
      document.querySelector(".code-input-panel").classList.contains("is-collapsed"),
    ).toBe(false);
    expect(area.value).toBe("");
    expect(document.querySelector(".run-status").textContent).toContain(
      "Enter the input lines",
    );
    expect(document.activeElement).toBe(area);

    area.value = "Ada\n42";
    await handleRunAction(pre);
    expect(fake.calls.length).toBe(1);
    expect(fake.calls[0].opts.stdinLines).toEqual(["Ada", "42"]);
  });

  it("changing the code clears provided lines instead of feeding them to the new program", async () => {
    const fake = makeFakeRunner();
    _overrideRunnerForTests(fake);
    const pre = makePre("python", 'name = input("Name? ")', "run");
    document.body.appendChild(pre);

    await handleRunAction(pre); // prompt-first: reveals the panel
    const area = document.querySelector(".code-input-area");
    area.value = "Ada";

    await handleEditAction(pre);
    const draft = pre.querySelector(".code-edit-area");
    draft.value = 'other = input("Other? ")';
    draft.dispatchEvent(new window.Event("input", { bubbles: true }));
    expect(area.value).toBe("");

    await handleRunAction(pre);
    expect(fake.calls.length).toBe(0);
    expect(document.querySelector(".run-status").textContent).toContain(
      "Enter the input lines",
    );

    area.value = "Zed";
    await handleRunAction(pre);
    expect(fake.calls.length).toBe(1);
    expect(fake.calls[0].opts.code).toBe('other = input("Other? ")');
    expect(fake.calls[0].opts.stdinLines).toEqual(["Zed"]);
  });

  it("initializes session state for a shipped panel element", async () => {
    // HTML exports ship the panel element without live session state;
    // the first Run in the viewer must initialize it, not throw.
    const fake = makeFakeRunner();
    _overrideRunnerForTests(fake);
    const pre = makePre("python", 'name = input("Name? ")', 'run stdin="Ada\\n42"');
    document.body.appendChild(pre);
    pre.setAttribute("data-run-id", "run-block-900");
    const shipped = document.createElement("div");
    shipped.className = "code-input-panel is-collapsed";
    shipped.setAttribute("data-run-for", "run-block-900");
    shipped.innerHTML =
      '<div class="input-head"><span class="input-hint"></span></div>' +
      '<textarea class="code-input-area">Ada\n42</textarea>';
    pre.after(shipped);

    await handleRunAction(pre);
    expect(fake.calls.length).toBe(1);
    expect(fake.calls[0].opts.stdinLines).toEqual(["Ada", "42"]);
  });

  it("reports running out of input in the meta line and output", async () => {
    const fake = makeFakeRunner();
    _overrideRunnerForTests(fake);
    const pre = makePre("python", 'name = input("Name? ")', 'run stdin="Ada"');
    document.body.appendChild(pre);

    await handleRunAction(pre);
    fake.calls[0].opts.onDone({
      ok: false,
      durationMs: 40,
      stdinConsumed: 1,
      stdinTotal: 1,
      stdinExhausted: true,
    });
    expect(document.querySelector(".run-meta").textContent).toBe(
      "Failed · ran out of input (1/1 lines)",
    );
    expect(document.querySelector(".code-run-output").textContent).toContain(
      "Ran out of provided input lines",
    );
  });

  it("keeps a seeded blank line as one provided line", async () => {
    const fake = makeFakeRunner();
    _overrideRunnerForTests(fake);
    const pre = makePre("python", "print(repr(input()))", 'run stdin=""');
    document.body.appendChild(pre);

    const panel = ensureInputPanel(pre);
    expect(panel.querySelector(".input-count").textContent).toBe("1 line");

    await handleRunAction(pre);
    expect(fake.calls[0].opts.stdinLines).toEqual([""]);
  });

  it("skips run ids already used in the document", () => {
    const probe = makePre("python", "x = 1");
    document.body.appendChild(probe);
    ensureOutputPanel(probe);
    const used = Number(probe.getAttribute("data-run-id").replace("run-block-", ""));
    // A shipped block already owns the next id the counter would hand out.
    const shipped = document.createElement("div");
    shipped.setAttribute("data-run-for", `run-block-${used + 1}`);
    document.body.appendChild(shipped);

    const pre = makePre("python", "y = 2");
    document.body.appendChild(pre);
    ensureOutputPanel(pre);
    expect(pre.getAttribute("data-run-id")).not.toBe(`run-block-${used + 1}`);
  });

  it("clears answers typed after a code edit when the draft changes again", async () => {
    const fake = makeFakeRunner();
    _overrideRunnerForTests(fake);
    const pre = makePre("python", 'name = input("Name? ")', "run");
    document.body.appendChild(pre);

    await handleRunAction(pre); // prompt-first: reveals the panel
    const area = document.querySelector(".code-input-area");
    area.value = "Ada";
    area.dispatchEvent(new window.Event("input", { bubbles: true }));

    await handleEditAction(pre);
    const draft = pre.querySelector(".code-edit-area");
    draft.value = 'other = input("Other? ")';
    draft.dispatchEvent(new window.Event("input", { bubbles: true }));
    expect(area.value).toBe("");

    // Typed while editing: bound to the draft, so the next change clears it.
    area.value = "Zed";
    area.dispatchEvent(new window.Event("input", { bubbles: true }));
    draft.value = 'third = input("Third? ")';
    draft.dispatchEvent(new window.Event("input", { bubbles: true }));
    expect(area.value).toBe("");
  });

  it("offers the input panel when an undetected program runs out of stdin", async () => {
    const fake = makeFakeRunner();
    _overrideRunnerForTests(fake);
    // Builds "input" at runtime: the heuristic cannot see the read.
    const pre = makePre("python", 'exec("name = in" + "put()")', "run");
    document.body.appendChild(pre);

    await handleRunAction(pre);
    expect(fake.calls.length).toBe(1);
    fake.calls[0].opts.onDone({
      ok: false,
      stdinExhausted: true,
      stdinTotal: 0,
      stdinConsumed: 0,
    });

    const panel = document.querySelector(".code-input-panel");
    expect(panel).not.toBeNull();
    expect(panel.classList.contains("is-collapsed")).toBe(false);

    const area = panel.querySelector(".code-input-area");
    area.value = "Ada";
    area.dispatchEvent(new window.Event("input", { bubbles: true }));
    await handleRunAction(pre);
    expect(fake.calls.length).toBe(2);
    expect(fake.calls[1].opts.stdinLines).toEqual(["Ada"]);
  });

  it("stops toggle clicks from reaching delegated handlers", () => {
    const pre = makePre("python", 'name = input("Name? ")', 'run stdin="Ada"');
    document.body.appendChild(pre);
    const panel = ensureInputPanel(pre);
    const outer = vi.fn();
    document.addEventListener("click", outer);
    panel.querySelector(".input-toggle").click();
    document.removeEventListener("click", outer);
    expect(outer).not.toHaveBeenCalled();
  });
});

describe("handleEditAction", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  function makeEditablePre() {
    const pre = makePre("python", "x = 1", "run");
    const button = document.createElement("button");
    button.className = "code-edit-button";
    pre.appendChild(button);
    document.body.appendChild(pre);
    return { pre, button };
  }

  it("enters edit mode with a draft carrying the fence source", () => {
    const { pre, button } = makeEditablePre();

    handleEditAction(pre);

    expect(pre.classList.contains("is-editing")).toBe(true);
    const textarea = pre.querySelector(".code-edit-area");
    expect(textarea?.value).toBe("x = 1");
    expect(button.getAttribute("aria-label")).toBe("Reset code");
    expect(button.getAttribute("title")).toBe("Reset");
  });

  it("reset restores the original code and the edit button", () => {
    const { pre, button } = makeEditablePre();
    handleEditAction(pre);
    pre.querySelector(".code-edit-area").value = "y = 2";

    handleEditAction(pre);

    expect(pre.classList.contains("is-editing")).toBe(false);
    expect(pre.querySelector(".code-edit-area")).toBeNull();
    expect(pre.querySelector("code").textContent).toBe("x = 1");
    expect(button.getAttribute("aria-label")).toBe("Edit code");
    expect(button.getAttribute("title")).toBe("Edit");
  });

  it("ignores blocks without the run opt-in", () => {
    const pre = makePre("python", "x = 1");
    document.body.appendChild(pre);

    handleEditAction(pre);

    expect(pre.classList.contains("is-editing")).toBe(false);
    expect(pre.querySelector(".code-edit-area")).toBeNull();
  });

  it("a button created for an editing pre reflects the reset state", () => {
    const pre = makePre("python", "x = 1", "run");
    document.body.appendChild(pre);
    handleEditAction(pre);

    const button = createEditButton(pre);
    pre.appendChild(button);

    expect(button.getAttribute("aria-label")).toBe("Reset code");
    expect(button.querySelector("svg")).not.toBeNull();
  });

  it("acts on the pre it currently lives in, not the one it was created for", () => {
    const original = makePre("python", "x = 1", "run");
    document.body.appendChild(original);
    const button = createEditButton(original);
    original.appendChild(button);

    // The theme re-highlight swap moves the button onto a fresh pre.
    const replacement = makePre("python", "y = 2", "run");
    document.body.appendChild(replacement);
    replacement.appendChild(button);

    button.click();

    expect(replacement.classList.contains("is-editing")).toBe(true);
    expect(original.classList.contains("is-editing")).toBe(false);
    expect(replacement.querySelector(".code-edit-area")?.value).toBe("y = 2");
  });

  it("runs the live draft, not the fence source", async () => {
    const fake = makeFakeRunner();
    _overrideRunnerForTests(fake);
    const { pre } = makeEditablePre();
    handleEditAction(pre);
    pre.querySelector(".code-edit-area").value = "print('edited')";

    await handleRunAction(pre);

    expect(fake.calls[0].opts.code).toBe("print('edited')");
  });

  it("runs the pristine source again after reset", async () => {
    const fake = makeFakeRunner();
    _overrideRunnerForTests(fake);
    const { pre } = makeEditablePre();
    handleEditAction(pre);
    pre.querySelector(".code-edit-area").value = "y = 2";
    handleEditAction(pre);

    await handleRunAction(pre);

    expect(fake.calls[0].opts.code).toBe("x = 1");
  });
});

describe("edit mode highlighting", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  afterEach(() => {
    setEditHighlighter(null);
    vi.useRealTimers();
  });

  function makeRunnable() {
    const pre = makePre("python", "x = 1", "run");
    document.body.appendChild(pre);
    return pre;
  }

  it("overlays a token layer that tracks the draft", async () => {
    vi.useFakeTimers();
    setEditHighlighter((source) => `<pre class="shiki"><code>tok:${source}</code></pre>`);
    const pre = makeRunnable();

    handleEditAction(pre);

    const stack = pre.querySelector(".code-edit-stack");
    expect(stack).not.toBeNull();
    expect(stack.querySelector(".code-edit-highlight")).not.toBeNull();
    expect(pre.querySelector(".code-edit-area").value).toBe("x = 1");

    await vi.advanceTimersByTimeAsync(130);
    expect(stack.querySelector(".code-edit-highlight pre")?.textContent).toBe(
      "tok:x = 1",
    );

    const textarea = pre.querySelector(".code-edit-area");
    textarea.value = "y = 2";
    textarea.dispatchEvent(new window.Event("input"));
    await vi.advanceTimersByTimeAsync(130);
    expect(stack.querySelector(".code-edit-highlight pre")?.textContent).toBe(
      "tok:y = 2",
    );
    expect(stack.classList.contains("is-plain")).toBe(false);
  });

  it("falls back to visible draft text when highlighting fails", async () => {
    vi.useFakeTimers();
    setEditHighlighter(async () => null);
    const pre = makeRunnable();

    handleEditAction(pre);
    await vi.advanceTimersByTimeAsync(130);

    expect(pre.querySelector(".code-edit-stack").classList.contains("is-plain")).toBe(
      true,
    );
  });

  it("stays plain-text without a registered highlighter", () => {
    const pre = makeRunnable();

    handleEditAction(pre);

    expect(pre.querySelector(".code-edit-stack")).toBeNull();
    expect(pre.querySelector(".code-edit-area")).not.toBeNull();
  });
});

describe("schedulePythonWarm", () => {
  it("warms when the content has a runnable python block", async () => {
    document.body.innerHTML = "";
    const warmPython = vi.fn();
    _overrideRunnerForTests({ runCode: vi.fn(), warmPython });
    document.body.appendChild(makePre("python", "x = 1", "run"));

    let scheduled = 0;
    schedulePythonWarm(document.body, {
      schedule: (fn) => {
        scheduled += 1;
        fn();
      },
    });

    expect(scheduled).toBe(1);
    await Promise.resolve();
    expect(warmPython).toHaveBeenCalledTimes(1);
  });

  it("does not warm without a runnable python block", () => {
    document.body.innerHTML = "";
    const warmPython = vi.fn();
    _overrideRunnerForTests({ runCode: vi.fn(), warmPython });
    document.body.appendChild(makePre("javascript", "let x;", "run"));

    let scheduled = 0;
    schedulePythonWarm(document.body, {
      schedule: (fn) => {
        scheduled += 1;
        fn();
      },
    });

    expect(scheduled).toBe(0);
    expect(warmPython).not.toHaveBeenCalled();
  });
});

describe("turtle stage blocks", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("treats python stage fences as runnable stage blocks", () => {
    const stage = makePre("python", "forward(10)", "stage");
    expect(isStageCodeBlock(stage)).toBe(true);
    expect(isRunnableCodeBlock(stage)).toBe(true);
    // Stage is python-only in v1: javascript needs run and stays non-stage.
    expect(isStageCodeBlock(makePre("javascript", "forward(10)", "stage"))).toBe(false);
    expect(isRunnableCodeBlock(makePre("javascript", "x;", "stage"))).toBe(false);
    expect(isStageCodeBlock(makePre("python", "forward(10)", "run"))).toBe(false);
    expect(isStageCodeBlock(makePre("python", "  ", "stage"))).toBe(false);
  });

  it("builds a square from forward/right ops in screen coordinates", () => {
    const events = computeTurtleTimeline([
      ["forward", 100],
      ["right", 90],
      ["forward", 100],
      ["right", 90],
      ["forward", 100],
      ["right", 90],
      ["forward", 100],
    ]);
    const segments = events.filter((e) => !e.pause);
    expect(segments.map((s) => [s.x1, s.y1, s.x2, s.y2])).toEqual([
      [0, 0, 100, 0],
      [100, 0, 100, 100],
      [100, 100, 0, 100],
      [0, 100, 0, 0],
    ]);
    expect(events.filter((e) => e.pause)).toHaveLength(3);
  });

  it("honors pen state, color, width, goto (y-up), and left turns", () => {
    const events = computeTurtleTimeline([
      ["color", "red"],
      ["width", 3],
      ["penup"],
      ["goto", 50, 50],
      ["pendown"],
      ["forward", 10],
      ["left", 90],
      ["forward", 10],
    ]);
    const segments = events.filter((e) => !e.pause);
    expect(segments).toHaveLength(2);
    expect(segments[0]).toMatchObject({
      x1: 50,
      y1: -50,
      x2: 60,
      y2: -50,
      stroke: "red",
      width: 3,
    });
    // Facing east, left turns north: screen y decreases.
    expect(segments[1]).toMatchObject({ x1: 60, y1: -50, x2: 60, y2: -60 });
  });

  it("clear wipes earlier segments but keeps the turtle pose", () => {
    const segments = computeTurtleTimeline([
      ["forward", 10],
      ["clear"],
      ["forward", 10],
    ]).filter((e) => !e.pause);
    expect(segments).toHaveLength(1);
    expect(segments[0]).toMatchObject({ x1: 10, y1: 0, x2: 20, y2: 0 });
  });

  it("ensureStagePanel creates and reuses a paired stage after the pre", () => {
    const pre = makePre("python", "forward(10)", "stage");
    document.body.appendChild(pre);

    const panel = ensureStagePanel(pre);
    expect(panel.className).toBe("turtle-stage");
    expect(panel.previousElementSibling).toBe(pre);
    expect(panel.getAttribute("data-stage-for")).toBe(pre.getAttribute("data-run-id"));
    expect(panel.querySelector("svg")?.getAttribute("viewBox")).toBe("-320 -200 640 400");
    expect(panel.querySelector(".turtle-stage__hint")?.textContent).toBe(
      "Press Run to draw.",
    );
    expect(panel.querySelectorAll(".turtle-origin path")).toHaveLength(2);
    expect(ensureStagePanel(pre)).toBe(panel);
  });

  it("runs stage blocks with stage set and replays ops onto the stage", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeRunner();
      _overrideRunnerForTests(fake);

      const pre = makePre("python", "forward(100)", "stage");
      const button = document.createElement("button");
      button.className = "code-run-button";
      pre.appendChild(button);
      document.body.appendChild(pre);

      await handleRunAction(pre);
      expect(fake.calls).toHaveLength(1);
      expect(fake.calls[0].opts.stage).toBe(true);

      const stagePanel = document.querySelector(".turtle-stage");
      const outputPanel = document.querySelector(".code-run-output");
      expect(stagePanel.previousElementSibling).toBe(pre);
      expect(outputPanel.previousElementSibling).toBe(stagePanel);

      fake.calls[0].opts.onDone({
        ok: true,
        ops: [
          ["forward", 100],
          ["right", 90],
          ["forward", 100],
        ],
      });
      await vi.advanceTimersByTimeAsync(1000);

      const paths = stagePanel.querySelectorAll(".turtle-drawings path");
      expect(paths).toHaveLength(2);
      expect(paths[0].getAttribute("d")).toBe("M 0 0 L 100 0");
      expect(paths[1].getAttribute("d")).toBe("M 100 0 L 100 100");
      expect(stagePanel.classList.contains("has-drawing")).toBe(true);
      // A drawing program prints nothing — that is not "no output".
      expect(outputPanel.querySelector(".run-empty")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores ops and leaves the hint when playTurtleOps gets none", () => {
    const pre = makePre("python", "forward(10)", "stage");
    document.body.appendChild(pre);
    const panel = ensureStagePanel(pre);

    playTurtleOps(panel, []);
    expect(panel.classList.contains("has-drawing")).toBe(false);
    expect(panel.querySelector(".turtle-stage__hint")).not.toBeNull();
  });

  it("scales a long replay down to the total budget", () => {
    const ops = [];
    for (let i = 0; i < 60; i++) {
      ops.push(["forward", i * 3], ["right", 59]);
    }
    const events = computeTurtleTimeline(ops);
    const total = events.reduce((sum, e) => sum + e.durationMs, 0);
    expect(total).toBeLessThanOrEqual(4000);
    expect(events.filter((e) => !e.pause)).toHaveLength(59);
  });

  it("resets the segment cap on clear", () => {
    const ops = Array.from({ length: 10001 }, () => ["forward", 1]);
    ops.push(["clear"], ["forward", 1]);
    const segments = computeTurtleTimeline(ops).filter((e) => !e.pause);
    expect(segments).toHaveLength(1);
    expect(segments[0]).toMatchObject({ x1: 10001, y1: 0, x2: 10002, y2: 0 });
  });

  it("notes truncation when the op cap is hit", async () => {
    const fake = makeFakeRunner();
    _overrideRunnerForTests(fake);
    const pre = makePre("python", "forward(1)", "stage");
    const button = document.createElement("button");
    button.className = "code-run-button";
    pre.appendChild(button);
    document.body.appendChild(pre);

    await handleRunAction(pre);
    fake.calls[0].opts.onDone({
      ok: true,
      ops: Array.from({ length: 10000 }, () => ["forward", 1]),
    });

    const panel = document.querySelector(".code-run-output");
    expect(panel.textContent).toContain("10,000-operation limit");
  });

  it("stage drawings open in click-to-zoom like other diagrams", async () => {
    vi.useFakeTimers();
    let zoom;
    try {
      const pre = makePre("python", "forward(10)", "stage");
      document.body.appendChild(pre);
      const panel = ensureStagePanel(pre);
      playTurtleOps(panel, [["forward", 10]]);
      await vi.advanceTimersByTimeAsync(100);
      expect(panel.classList.contains("has-drawing")).toBe(true);

      zoom = attachMediaZoom(document.body);
      panel
        .querySelector(".turtle-drawings path")
        .dispatchEvent(
          new window.MouseEvent("click", { bubbles: true, cancelable: true }),
        );
      expect(document.querySelector(".media-zoom")?.classList.contains("is-open")).toBe(
        true,
      );
    } finally {
      zoom?.destroy();
      vi.useRealTimers();
    }
  });

  it("turns dot ops into positioned circles in the timeline", () => {
    const events = computeTurtleTimeline([["dot", 10, 20, 8, "red"]]);
    expect(events).toHaveLength(1);
    expect(events[0].dot).toEqual({ cx: 10, cy: -20, r: 4, fill: "red" });
  });

  it("replays dot ops as filled circles", async () => {
    vi.useFakeTimers();
    try {
      const pre = makePre("python", "dot(10)", "stage");
      document.body.appendChild(pre);
      const panel = ensureStagePanel(pre);

      playTurtleOps(panel, [["dot", 0, 0, 10, "red"]]);
      await vi.advanceTimersByTimeAsync(100);

      const circle = panel.querySelector(".turtle-drawings circle");
      expect(circle?.getAttribute("r")).toBe("5");
      expect(circle?.getAttribute("fill")).toBe("red");
      expect(panel.classList.contains("has-drawing")).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("discardRunPanel removes the stage panel too", () => {
    const pre = makePre("python", "forward(10)", "stage");
    document.body.appendChild(pre);
    ensureStagePanel(pre);
    const runId = pre.getAttribute("data-run-id");

    discardRunPanel(runId);
    expect(document.querySelector(".turtle-stage")).toBeNull();
  });
});
