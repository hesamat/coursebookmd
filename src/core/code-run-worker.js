/**
 * Worker source for the code runner.
 *
 * Bundled by Vite as a classic inline worker (`?worker&inline`): it compiles
 * to an IIFE that is instantiated from a Blob URL, which also works on
 * file:// exported books. Local imports are fine (Vite bundles them), but
 * worker-only globals are reached through `self` — also so ESLint's
 * no-undef stays quiet about the dynamically loaded `loadPyodide`.
 *
 * Main → worker: { type: "run", id, lang, code, pyodideUrl, stage? }
 *                { type: "warm", id, pyodideUrl }
 * Worker → main: { type: "status", id, message }
 *                { type: "output", id, stream: "stdout"|"stderr", text }
 *                { type: "done", id, ok, durationMs, ops? }  // turtle ops when stage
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
  try {
    // Body of an async function: top-level await and return work naturally.
    await new AsyncFunction(code)();
  } finally {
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
__coursebook_turtle_ops__ = []
def __op(*args):
    if len(__coursebook_turtle_ops__) < 10000:
        __coursebook_turtle_ops__.append(list(args))
def forward(distance):
    __op("forward", float(distance))
def back(distance):
    __op("back", float(distance))
def right(angle):
    __op("right", float(angle))
def left(angle):
    __op("left", float(angle))
def penup():
    __op("penup")
def pendown():
    __op("pendown")
def color(name):
    __op("color", str(name))
def width(w):
    __op("width", float(w))
def goto(x, y):
    __op("goto", float(x), float(y))
def home():
    __op("home")
def clear():
    __op("clear")
def speed(s):
    try:
        __op("speed", float(s))
    except Exception:
        pass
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

async function runPython(id, code, pyodideUrl, stage = false) {
  const py = await ensurePyodide(id, pyodideUrl);
  py.setStdout({ batched: (text) => emitOutput(id, "stdout", `${text}\n`) });
  py.setStderr({ batched: (text) => emitOutput(id, "stderr", `${text}\n`) });
  py.setStdin({
    stdin: () => {
      throw new Error("input() is not supported in the browser code runner");
    },
  });

  let globals = null;
  if (resident) globals = freshNamespace(py);
  const source = stage
    ? `${TURTLE_STUB}\n${stripReplPrompts(code)}`
    : stripReplPrompts(code);
  let result;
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
  const { id, lang, code, pyodideUrl, stage } = msg;

  outputBudget = MAX_OUTPUT_CHARS;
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
    });
  }
};
