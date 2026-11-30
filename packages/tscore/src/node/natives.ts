import {
  messageOf,
  type Answer,
  type CoreMessage,
  type NativeAnswer,
  type WaitingNative,
} from "./messages.ts";

/** A native interface call: answered by the test's answer for it, or left waiting for the test. */
export function callNative(
  answer: Answer,
  id: number,
  message: CoreMessage,
  natives: Map<string, NativeAnswer> | undefined,
  waiting: WaitingNative[],
): void {
  const name = `${message.name}.${message.method}`;
  const args = JSON.parse(message.args ?? "[]") as unknown[];
  const reply = (value: unknown) => {
    if (id === 0) return;
    if (message.stream) return answer(id, true, JSON.stringify(value ?? null), true);
    answer(id, true, value === undefined ? "null" : JSON.stringify(value));
  };
  const end = () => answer(id, true, "", false);
  const fail = (code: string, text: string) =>
    answer(id, false, JSON.stringify({ code, message: text }));
  const given = natives?.get(name);
  if (!given) {
    const failWith = (code: string, text?: string) => fail(code, text ?? code);
    waiting.push({ name, args, answer: reply, fail: failWith, push: reply, end });
    return;
  }
  const replyAll = (value: unknown) => {
    if (!message.stream) return reply(value);
    for (const item of (value as unknown[] | undefined) ?? []) reply(item);
    end();
  };
  Promise.resolve()
    .then(() => given(...args))
    .then(replyAll)
    .catch((error: unknown) =>
      fail((error as { code?: string } | null)?.code ?? "error", messageOf(error)),
    );
}
