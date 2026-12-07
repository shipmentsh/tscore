import { state } from "tscore";

export type Note = { id: string; title: string };

export const notes = state<Note[]>([], {
  keep: true,
  sample: [{ id: "1", title: "Buy oat milk" }],
});

export async function addNote(title: string) {
  if (title.trim() === "") return;
  notes.set([...notes.get(), { id: crypto.randomUUID(), title: title.trim() }]);
}
