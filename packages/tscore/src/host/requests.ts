import { CoreError } from "./errors.ts";
import { post } from "./send.ts";

type Answer = (ok: boolean, value: string, more: boolean) => void;

const answers = new Map<number, Answer>();
/** Requests the host hasn't answered yet, for tscore state: each one's message and when it went. */
export const waiting = new Map<number, { message: string; sent: number }>();
let lastID = 0;

export function nextID(): number {
  lastID = lastID + 1;
  return lastID;
}

/** Sends a request that the host answers once. The message is a JSON object without its id. */
export function ask(message: string): Promise<string> {
  const id = nextID();
  return new Promise<string>((resolve, reject) => {
    answers.set(id, (ok, value) => {
      answers.delete(id);
      waiting.delete(id);
      if (ok) resolve(value);
      else reject(hostError(value));
    });
    request(id, message);
  });
}

/** Sends a request the host keeps answering until it says there's no more. It's waiting only until its first answer. */
export function open(message: string, answer: Answer): number {
  const id = nextID();
  answers.set(id, (ok, value, more) => {
    waiting.delete(id);
    if (!more) answers.delete(id);
    answer(ok, value, more);
  });
  request(id, message);
  return id;
}

/** Stops listening for a request's answers. */
export function forget(id: number): void {
  answers.delete(id);
  waiting.delete(id);
}

/** Hands the host's answer to the request it answers, if that's still listening. */
export function answered(id: number, ok: boolean, value: string, more: boolean): void {
  const answer = answers.get(id);
  if (answer !== undefined) answer(ok, value, more);
}

function request(id: number, message: string): void {
  waiting.set(id, { message, sent: Date.now() });
  post(`{"id":${id},${message.slice(1)}`);
}

/** A failed answer's {code, message}, or its text as the message when a host sent something else. */
export function hostError(value: string): CoreError {
  try {
    const parsed = JSON.parse(value) as { code: string; message: string };
    return new CoreError(parsed.code, parsed.message);
  } catch {
    return new CoreError("error", value);
  }
}
