import { clock } from "tscore/testing";
import { expect, test } from "vite-plus/test";

import { fail, greet, launches, saveToken, token } from "./index.ts";

test("greets by name after a request to example.com", async () => {
  const greeting = await clock.run(greet("Ada"));
  expect(greeting.text).toBe("Hello, Ada");
  expect(greeting.status).toBe(200);
});

test("asks for a name first", async () => {
  await expect(greet(" ")).rejects.toThrow("Type a name first");
});

test("keeps a token", async () => {
  await saveToken("Test-1");
  expect(await token()).toBe("Test-1");
});

test("counts this launch", async () => {
  await clock.settle();
  expect(launches.get()?.count).toBe(1);
});

test("throws from TypeScript", async () => {
  await expect(fail()).rejects.toThrow("This error comes from core/index.ts");
});
