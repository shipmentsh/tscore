// @vitest-environment jsdom
import { act, createElement, StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";

import { derived, onCleanup, state } from "../src/index.ts";
import { keptOnWeb } from "../src/index.web.ts";
import { useModel, useValue } from "../src/react.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A search screen model over notes, and the searches open now. */
function searching() {
  const notes = state(["Milk", "Eggs"]);
  const open: string[] = [];
  function search(text: string) {
    open.push(text);
    onCleanup(() => open.splice(open.indexOf(text), 1));
    return { found: derived(() => notes.get().filter((note) => note.includes(text))) };
  }
  let setText = (_text: string) => {};
  function Results() {
    const [text, set] = useState("M");
    setText = set;
    return createElement("p", null, useValue(useModel(search, text).found).join(","));
  }
  return { notes, open, Results, setText: (text: string) => setText(text) };
}

test("useModel opens a screen model for a component, and releases it as its arguments change and it goes", () => {
  const { notes, open, Results, setText } = searching();
  const root = document.createElement("div");
  const app = createRoot(root);
  act(() => app.render(createElement(Results)));
  expect(root.textContent).toBe("Milk");
  expect(open).toEqual(["M"]);
  act(() => setText("E"));
  expect(root.textContent).toBe("Eggs");
  expect(open).toEqual(["E"]);
  act(() => notes.set(["Milk", "Eggs", "Eel"]));
  expect(root.textContent).toBe("Eggs,Eel");
  act(() => app.unmount());
  expect(open).toEqual([]);
});

test("useModel keeps a live model through Strict Mode's second effect", () => {
  const { notes, Results, setText } = searching();
  const root = document.createElement("div");
  const app = createRoot(root);
  act(() => app.render(createElement(StrictMode, null, createElement(Results))));
  expect(root.textContent).toBe("Milk");
  act(() => notes.set(["Milk", "Mint"]));
  expect(root.textContent).toBe("Milk,Mint");
  act(() => setText("i"));
  expect(root.textContent).toBe("Milk,Mint");
  act(() => app.unmount());
});

test("keptOnWeb survives corrupted storage, undefined values, and setItem quota failures", () => {
  localStorage.setItem("tscore.kept.broken", "{not-json");
  const value = state<string | undefined>("init");
  keptOnWeb("broken", value);
  expect(value.get()).toBe("init");

  value.set(undefined);
  expect(localStorage.getItem("tscore.kept.broken")).toBe("null");

  const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("QuotaExceededError");
  });
  let notified = 0;
  value.subscribe(() => {
    notified += 1;
  });
  try {
    expect(() => value.set("next")).not.toThrow();
    expect(value.get()).toBe("next");
    expect(notified).toBe(1);
  } finally {
    spy.mockRestore();
  }
});
