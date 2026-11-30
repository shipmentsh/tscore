import { startNodeHost, type FetchStub, type NativeAnswer } from "../node.ts";

export const natives = new Map<string, NativeAnswer>();
export const fetches = new Map<string, FetchStub>();
export const host = startNodeHost({ natives, fetches });
