import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const script = readFileSync(new URL("../content-script.js", import.meta.url), "utf8");

function simulate(enabled) {
  const clock = { state: "Processing" };
  const listener = { addListener() {} };
  const context = {
    clock, document: { querySelector: () => ({}), querySelectorAll: () => [] },
    chrome: { runtime: { onConnect: listener, onMessage: listener } },
    setInterval() {},
    setTimeout(callback, ms) { clock.fire = callback; clock.delay = ms; return 1; },
    clearTimeout() { clock.cleared = true; },
    MutationObserver: class {
      constructor(callback) { clock.change = callback; }
      observe() {}
      disconnect() { clock.disconnected = true; }
    }
  };
  // Exercise the actual content script timer without a live Studio tab.
  runInNewContext(script.replace("  chrome.runtime.onConnect.addListener", `
    findRow = () => ({});
    componentCellState = () => clock.state;
    clock.wait = waitForAudioTransferConfirmed;
    chrome.runtime.onConnect.addListener`), context);
  clock.result = clock.wait("Spanish", () => {}, enabled);
  return clock;
}

test("unchanged Processing advances after three minutes without a DOM mutation", async () => {
  const clock = simulate(true);
  assert.equal(clock.delay, 180000);
  clock.fire();
  const result = await clock.result;
  assert.equal(result.timedOut, true);
  assert.equal(result.processing, true);
  assert.equal(clock.disconnected, true);
  assert.equal(clock.cleared, true);
});

test("published or numeric progress wins even at the deadline", async () => {
  for (const state of ["Published", "Processing 0%", "Processing 95%"]) {
    const clock = simulate(true);
    clock.state = state;
    if (state === "Published") clock.fire();
    else clock.change();
    assert.equal((await clock.result).state, state);
    assert.equal(clock.cleared, true);
  }
});

test("unclear audio at the deadline is flagged for review", async () => {
  const clock = simulate(true);
  clock.state = "–";
  clock.fire();
  assert.equal((await clock.result).processing, false);
});

test("manual and unchecked waits retain the original timeout", async () => {
  for (const setting of [undefined, false]) {
    const clock = simulate(setting);
    assert.equal(clock.delay, 1800000);
    clock.state = "Published";
    clock.change();
    await clock.result;
  }
});
