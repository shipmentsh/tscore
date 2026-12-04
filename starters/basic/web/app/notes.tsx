"use client";

import { addNote, notes } from "@core";
import { useState, type SubmitEvent } from "react";
import { useValue } from "tscore/react";

export function Notes() {
  const list = useValue(notes);
  const [title, setTitle] = useState("");

  async function add(event: SubmitEvent) {
    event.preventDefault();
    await addNote(title);
    setTitle("");
  }

  return (
    <>
      <form onSubmit={add}>
        <input
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder="New note"
        />
      </form>
      <ul>
        {list.map((note) => (
          <li key={note.id}>{note.title}</li>
        ))}
      </ul>
    </>
  );
}
