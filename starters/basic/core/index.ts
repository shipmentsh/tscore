import { state } from "tscore";

export type Note = { id: string; title: string };

export const notes = state<Note[]>([], {
  keep: true,
  sample: [{ id: "1", title: "Buy milk" }],
});

export async function addNote(title: string): Promise<void> {
  if (title.trim() === "") return;
  notes.set([...notes.get(), { id: crypto.randomUUID(), title: title.trim() }]);
}
