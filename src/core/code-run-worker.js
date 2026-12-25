/**
 * Worker source for the code runner.
 *
 * Bundled by Vite as a classic inline worker (`?worker&inline`): it compiles
 * to an IIFE that is instantiated from a Blob URL, which also works on
 * file:// exported books. Local imports are fine (Vite bundles them), but
 * worker-only globals are reached through `self` — also so ESLint's
 * no-undef stays quiet about the dynamically loaded `loadPyodide`.
 *
 * Main → worker: { type: "run", id, lang, code, pyodideUrl, stage?, stdinLines? }
 *                { type: "warm", id, pyodideUrl }
 * Worker → main: { type: "status", id, message }
 *                { type: "output", id, stream: "stdout"|"stderr", text }
 *                { type: "done", id, ok, durationMs, ops?, stdinConsumed?, stdinTotal?, stdinExhausted? }
 *                { type: "warm-ok"|"warm-failed", id }
 *
 * A resident worker (one that received "warm") keeps the interpreter loaded
 * for the page's lifetime; each run then executes in a fresh namespace so
 * names never leak between runs. Cold workers boot a clean interpreter per
 * run and are discarded afterwards.
 */

import { stripReplPrompts } from "./utils.js";

const MAX_OUTPUT_CHARS = 200_000;

let outputBudget = MAX_OUTPUT_CHARS;
let resident = false;
let pyodide = null;
let pyodideReady = null;
// Per-run stdin queue (lines supplied up front by the reader/author).
// input()/prompt() consume in order; running out reads as EOF, exactly
// like a real terminal at end-of-file.
let activeStdinLines = [];
let activeStdinIndex = 0;
let activeStdinExhausted = false;

function nextStdinLine() {
  if (activeStdinIndex < activeStdinLines.length) {
    return activeStdinLines[activeStdinIndex++];
  }
  activeStdinExhausted = true;
  return undefined;
}

function post(message) {
  self.postMessage(message);
}

function emitOutput(id, stream, text) {
  if (!text || outputBudget <= 0) return;
  if (text.length > outputBudget) {
    post({ type: "output", id, stream, text: text.slice(0, outputBudget) });
    post({ type: "output", id, stream: "stderr", text: "\n[output truncated]" });
    outputBudget = 0;
    return;
  }
  outputBudget -= text.length;
  post({ type: "output", id, stream, text });
}

// ---- JavaScript ----

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;

function formatJsValue(value) {
  if (typeof value === "string") return value;
  if (value instanceof Error) return `${value.name}: ${value.message}`;
  if (typeof value === "function") return String(value);
  try {
    const json = JSON.stringify(value);
    return json === undefined ? String(value) : json;
  } catch {
    return String(value);
  }
}

async function runJavaScript(id, code) {
  const original = {};
  for (const method of ["log", "info", "debug", "warn", "error"]) {
    original[method] = console[method];
    const stream = method === "warn" || method === "error" ? "stderr" : "stdout";
    console[method] = (...args) => {
      emitOutput(id, stream, `${args.map(formatJsValue).join(" ")}\n`);
    };
  }
  // prompt() does not exist in a worker; shim it from the same stdin
  // queue Python uses, echoing prompt + answer like a terminal would.
  const hadPrompt = "prompt" in globalThis;
  const originalPrompt = globalThis.prompt;
  globalThis.prompt = (message) => {
    const line = nextStdinLine();
    if (line === undefined) return null;
    emitOutput(id, "stdout", `${message ?? ""}${line}\n`);
    return line;
  };
  try {
    // Body of an async function: top-level await and return work naturally.
    await new AsyncFunction(code)();
  } finally {
    if (hadPrompt) globalThis.prompt = originalPrompt;
    else delete globalThis.prompt;
    for (const method of Object.keys(original)) {
      console[method] = original[method];
    }
  }
}

// ---- Python (Pyodide) ----

// Classic workers load Pyodide's global script via importScripts; module
// workers (as served by the dev server) define importScripts but throw on
// the call, so the failure falls back to the CDN's ES module build.
async function loadPyodideScript(pyodideUrl) {
  if (typeof self.importScripts === "function") {
    try {
      self.importScripts(pyodideUrl);
      return self.loadPyodide;
    } catch {
      // Module worker — use the dynamic-import path below.
    }
  }
  const moduleUrl = pyodideUrl.replace(/\.js$/, ".mjs");
  const mod = await import(/* @vite-ignore */ moduleUrl);
  return mod.loadPyodide ?? mod.default?.loadPyodide;
}

async function ensurePyodide(id, pyodideUrl) {
  if (pyodide) return pyodide;
  if (!pyodideReady) {
    pyodideReady = (async () => {
      post({ type: "status", id, message: "Loading Python runtime…" });
      const loadPyodide = await loadPyodideScript(pyodideUrl);
      const indexURL = pyodideUrl.replace(/[^/]*$/, "");
      return await loadPyodide({ indexURL });
    })();
  }
  try {
    pyodide = await pyodideReady;
  } catch (err) {
    pyodideReady = null;
    const reason = err && err.message ? err.message : String(err);
    throw new Error(`Could not load the Python runtime: ${reason}`);
  }
  return pyodide;
}

// Turtle stub executed ahead of a stage block's code, in the same
// namespace: the drawing functions record operations into a list the
// main thread replays as SVG segments. Pure Python (no JS-callable
// injection) so it lands in the per-run namespace unchanged.
const TURTLE_STUB = `
import sys as _coursebook_sys
import types as _coursebook_types
import math as _coursebook_math

__coursebook_turtle_ops__ = []
def _op(*args):
    if len(__coursebook_turtle_ops__) < 10000:
        __coursebook_turtle_ops__.append(list(args))

_SPEED_WORDS = {"slowest": 1, "slow": 1.5, "normal": 3, "fast": 6, "fastest": 10}

class Turtle:
    def __init__(self, *args, **kwargs):
        self._x = 0.0
        self._y = 0.0
        self._heading = 0.0
        self._pen = True
        self._color = "currentColor"
        self._width = 2.0
        self._speed = 3
    def _travel(self, nx, ny):
        # Sync the shared replay pose to this turtle, then move: tuples
        # of penup/goto keep interleaved turtles drawing from their own
        # positions instead of the last writer's.
        _op("penup")
        _op("goto", self._x, self._y)
        if self._pen:
            _op("pendown")
            _op("color", self._color)
            _op("width", self._width)
        _op("goto", nx, ny)
        self._x, self._y = nx, ny
    def forward(self, distance):
        d = float(distance)
        r = _coursebook_math.radians(self._heading)
        self._travel(self._x + _coursebook_math.cos(r) * d,
                     self._y + _coursebook_math.sin(r) * d)
    def back(self, distance):
        self.forward(-float(distance))
    def right(self, angle):
        self._heading -= float(angle)
    def left(self, angle):
        self._heading += float(angle)
    def penup(self):
        self._pen = False
        _op("penup")
    def pendown(self):
        self._pen = True
        _op("pendown")
    def color(self, *args):
        try:
            if len(args) == 1:
                c = str(args[0])
            elif len(args) == 3:
                vals = [float(v) for v in args]
                if max(vals) <= 1.0:
                    vals = [v * 255 for v in vals]
                c = "#%02x%02x%02x" % tuple(max(0, min(255, round(v))) for v in vals)
            else:
                return
        except Exception:
            return
        self._color = c
        _op("color", c)
    def width(self, w=None):
        if w is None:
            return self._width
        self._width = float(w)
        _op("width", self._width)
    def goto(self, x, y):
        self._travel(float(x), float(y))
    def home(self):
        self._travel(0.0, 0.0)
        self._heading = 0.0
    def clear(self):
        _op("clear")
    def reset(self):
        _op("clear")
        self._x = 0.0
        self._y = 0.0
        self._heading = 0.0
        self._pen = True
        self._color = "currentColor"
        self._width = 2.0
    def speed(self, s=None):
        if s is None:
            return self._speed
        if isinstance(s, str):
            s = _SPEED_WORDS.get(s.lower(), 3)
        s = float(s)
        self._speed = s
        _op("speed", 10.0 if s == 0 else s)
    def circle(self, radius, extent=None, steps=None):
        r = float(radius)
        if r == 0:
            return
        if extent is None:
            extent = 360.0
        extent = float(extent)
        n = int(steps) if steps else max(12, int(abs(extent) / 10) or 1)
        if n <= 0:
            return
        step_angle = extent / n
        chord = 2 * abs(r) * _coursebook_math.sin(
            _coursebook_math.radians(abs(step_angle)) / 2)
        turn = step_angle if r > 0 else -step_angle
        if extent < 0:
            turn = -turn
        for _i in range(n):
            self.forward(chord)
            self._heading += turn
    def dot(self, size=None, color=None):
        d = float(size) if size is not None else self._width * 2
        c = str(color) if color is not None else self._color
        _op("dot", self._x, self._y, d, c)
    def done(self):
        pass
    def mainloop(self):
        pass
    def bye(self):
        pass

class Screen:
    def __init__(self, *args, **kwargs):
        pass
    def bgcolor(self, *args, **kwargs):
        pass
    def title(self, *args, **kwargs):
        pass
    def setup(self, *args, **kwargs):
        pass
    def exitonclick(self, *args, **kwargs):
        pass
    def mainloop(self):
        pass
    def bye(self):
        pass

_default_turtle = Turtle()
_names = ["forward", "back", "right", "left", "penup", "pendown", "color",
          "width", "goto", "home", "clear", "reset", "speed", "circle",
          "dot", "done", "mainloop"]
for _name in _names:
    globals()[_name] = getattr(_default_turtle, _name)
_turtle_module = _coursebook_types.ModuleType("turtle")
for _name in _names:
    setattr(_turtle_module, _name, getattr(_default_turtle, _name))
_turtle_module.Turtle = Turtle
_turtle_module.Screen = Screen
_turtle_module.__all__ = _names + ["Turtle", "Screen"]
_coursebook_sys.modules["turtle"] = _turtle_module
`;

async function collectTurtleOps(py, globals) {
  try {
    const value = await py.runPythonAsync(
      "__coursebook_turtle_ops__",
      globals ? { globals } : undefined,
    );
    const ops = value?.toJs ? value.toJs({ deep: true }) : [];
    return Array.isArray(ops) ? ops : [];
  } catch {
    return [];
  }
}

// Echo stub for provided stdin, executed separately ahead of the user
// source (so user traceback line numbers do not shift) only when the run
// carries input lines. It wraps the actual builtin `input` for the
// duration of the run, so `builtins.input(...)` and `from builtins import
// input` echo too: the original reads the queued line, then prompt +
// answer are written as one stdout line so the transcript reads like a
// terminal. On EOF the prompt still appears, then the EOFError propagates.
// The original is kept on the builtins module (not in run globals) and
// captured as default args, so user code clearing its globals cannot
// strand or break the wrapper.
const INPUT_ECHO_STUB = `
import builtins as _coursebook_builtins
import sys as _coursebook_sys
_coursebook_builtins._coursebook_orig_input = _coursebook_builtins.input
def _coursebook_echo_input(prompt="", _orig_input=_coursebook_builtins._coursebook_orig_input, _sys=_coursebook_sys):
    try:
        _coursebook_line = _orig_input()
    except EOFError:
        _sys.stdout.write(str(prompt) + "\\n")
        _sys.stdout.flush()
        raise
    _sys.stdout.write(str(prompt) + _coursebook_line + "\\n")
    _sys.stdout.flush()
    return _coursebook_line
_coursebook_builtins.input = _coursebook_echo_input
`;

// Runs in a finally after the user source: the interpreter is resident
// across runs, so the wrapper must never outlive this one. Self-contained
// (re-imports builtins) so it still restores after a globals-clearing run.
const INPUT_ECHO_RESTORE = `
import builtins as _coursebook_builtins_restore
_coursebook_builtins_restore.input = _coursebook_builtins_restore._coursebook_orig_input
del _coursebook_builtins_restore._coursebook_orig_input
`;

async function runPython(id, code, pyodideUrl, stage = false) {
  const py = await ensurePyodide(id, pyodideUrl);
  py.setStdout({ batched: (text) => emitOutput(id, "stdout", `${text}\n`) });
  py.setStderr({ batched: (text) => emitOutput(id, "stderr", `${text}\n`) });
  py.setStdin({ stdin: () => nextStdinLine() });

  let globals = null;
  if (resident) globals = freshNamespace(py);
  const hasStdin = activeStdinLines.length > 0;
  const source = stage
    ? `${TURTLE_STUB}\n${stripReplPrompts(code)}`
    : stripReplPrompts(code);
  let result;
  try {
    // Install inside the try so the finally below always restores the
    // builtin, even if installation itself fails partway.
    if (hasStdin) {
      await py.runPythonAsync(INPUT_ECHO_STUB, globals ? { globals } : undefined);
    }
    try {
      result = await py.runPythonAsync(source, globals ? { globals } : undefined);
    } catch (err) {
      // Drawing ops recorded before the failure still render; the error
      // itself is reported by the caller as before.
      const ops = await collectTurtleOps(py, globals);
      try {
        err.ops = ops;
      } catch {
        // A frozen/proxied error object — the ops are simply lost.
      }
      throw err;
    }
  } finally {
    if (hasStdin) {
      try {
        await py.runPythonAsync(INPUT_ECHO_RESTORE, globals ? { globals } : undefined);
      } catch {
        // Restoring the builtin must never mask the run's own outcome.
      }
    }
  }

  if (result !== undefined && result !== null) {
    try {
      py.globals.set("__coursebook_last", result);
      const repr = py.runPython("repr(__coursebook_last)");
      emitOutput(id, "stdout", `${repr}\n`);
    } catch {
      // A repr failure shouldn't mask a run that otherwise finished.
    } finally {
      if (result && typeof result.destroy === "function") result.destroy();
    }
  }
  return stage ? collectTurtleOps(py, globals) : [];
}

// A per-run namespace (fresh builtins-carrying dict) keeps the resident
// interpreter warm without leaking names between runs.
function freshNamespace(py) {
  try {
    return py.runPython("dict(__name__='__main__')");
  } catch {
    return null;
  }
}

self.onmessage = async (event) => {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === "warm") {
    resident = true;
    try {
      await ensurePyodide(msg.id, msg.pyodideUrl);
      post({ type: "warm-ok", id: msg.id });
    } catch (err) {
      const text = err && err.message ? err.message : String(err);
      emitOutput(msg.id, "stderr", `Could not prewarm the Python runtime: ${text}\n`);
      post({ type: "warm-failed", id: msg.id });
    }
    return;
  }

  if (msg.type !== "run") return;
  const { id, lang, code, pyodideUrl, stage, stdinLines } = msg;

  outputBudget = MAX_OUTPUT_CHARS;
  activeStdinLines = Array.isArray(stdinLines) ? stdinLines.map(String) : [];
  activeStdinIndex = 0;
  activeStdinExhausted = false;
  const startedAt = performance.now();
  let ok = true;
  let stageOps = [];
  try {
    if (lang === "python") {
      stageOps = (await runPython(id, code, pyodideUrl, stage === true)) ?? [];
    } else {
      await runJavaScript(id, code);
    }
  } catch (err) {
    ok = false;
    stageOps = err?.ops ?? stageOps;
    const text = err && err.message ? err.message : String(err);
    emitOutput(id, "stderr", `${text}\n`);
  } finally {
    // Cold workers are one-shot: the next run boots a clean interpreter.
    // A resident worker stays warm; the per-run namespace keeps state out.
    if (!resident) {
      pyodide = null;
      pyodideReady = null;
    }
    post({
      type: "done",
      id,
      ok,
      durationMs: Math.round(performance.now() - startedAt),
      ...(stageOps.length > 0 ? { ops: stageOps } : {}),
      ...(activeStdinLines.length > 0 || activeStdinExhausted
        ? {
            stdinConsumed: activeStdinIndex,
            stdinTotal: activeStdinLines.length,
            stdinExhausted: activeStdinExhausted,
          }
        : {}),
    });
  }
};
