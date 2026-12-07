import { reset } from "tscore/testing";
import { beforeEach, expect, test } from "vite-plus/test";

import { addNote, notes } from "./index.ts";

beforeEach(() => {
  reset();
  notes.set([]);
});

test("adds a note", async () => {
  await addNote(" Buy oat milk ");
  await addNote(" ");
  expect(notes.get().map((note) => note.title)).toEqual(["Buy oat milk"]);
});
