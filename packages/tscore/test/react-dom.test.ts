// @vitest-environment jsdom
import { act, createElement, StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { derived, onCleanup, state } from "../src/index.ts";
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

test("useModel opens a screen model for a component, and releases it as its arguments change and it goes", async () => {
  const { notes, open, Results, setText } = searching();
  const root = document.createElement("div");
  const app = createRoot(root);
  await act(() => app.render(createElement(Results)));
  expect(root.textContent).toBe("Milk");
  expect(open).toEqual(["M"]);
  await act(() => setText("E"));
  expect(root.textContent).toBe("Eggs");
  expect(open).toEqual(["E"]);
  await act(() => notes.set(["Milk", "Eggs", "Eel"]));
  expect(root.textContent).toBe("Eggs,Eel");
  await act(() => app.unmount());
  expect(open).toEqual([]);
});

test("useModel keeps a live model through Strict Mode's second effect", async () => {
  const { notes, Results, setText } = searching();
  const root = document.createElement("div");
  const app = createRoot(root);
  await act(() => app.render(createElement(StrictMode, null, createElement(Results))));
  expect(root.textContent).toBe("Milk");
  await act(() => notes.set(["Milk", "Mint"]));
  expect(root.textContent).toBe("Milk,Mint");
  await act(() => setText("i"));
  expect(root.textContent).toBe("Milk,Mint");
  await act(() => app.unmount());
});
