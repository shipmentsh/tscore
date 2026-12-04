import { expect, test } from "vite-plus/test";

import { addNote, notes } from "./index.ts";

test("adds a note", async () => {
  await addNote(" Buy milk ");
  await addNote(" ");
  expect(notes.get().map((note) => note.title)).toEqual(["Buy milk"]);
});
