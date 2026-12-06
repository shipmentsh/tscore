import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { expect, test } from "vite-plus/test";

import { derived, onCleanup, state } from "../src/index.ts";
import { useModel, useValue } from "../src/react.ts";

test("subscribe runs after each change, until it's stopped", () => {
  const count = state(0);
  const double = derived(() => count.get() * 2);
  const counts: number[] = [];
  const doubles: number[] = [];
  const stop = count.subscribe(() => counts.push(count.get()));
  double.subscribe(() => doubles.push(double.get()));
  count.set(1);
  count.set(1);
  stop();
  count.set(2);
  expect(counts).toEqual([1]);
  expect(doubles).toEqual([2, 4]);
});

test("useValue renders the value a state was made with on the server", () => {
  const title = state("Milk");
  title.set("Eggs");
  const Title = () => createElement("p", null, useValue(title));
  expect(renderToString(createElement(Title))).toBe("<p>Milk</p>");
});

test("useModel on the server renders a model's first values and stops it", () => {
  let stopped = false;
  function greeting(name: string) {
    onCleanup(() => (stopped = true));
    return { text: derived(() => `Hi ${name}`) };
  }
  const Greeting = () => createElement("p", null, useValue(useModel(greeting, "Ada").text));
  expect(renderToString(createElement(Greeting))).toBe("<p>Hi Ada</p>");
  expect(stopped).toBe(true);
});
