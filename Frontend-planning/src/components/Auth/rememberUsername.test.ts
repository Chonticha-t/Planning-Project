import { test } from "node:test";
import assert from "node:assert/strict";
import { readRemembered, saveRemembered } from "./rememberUsername.ts";

const memoryStore = () => {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => (data.has(k) ? data.get(k)! : null),
    setItem: (k: string, v: string) => void data.set(k, v),
  };
};

test("first visit: box ticked, no name", () => {
  assert.deepEqual(readRemembered(memoryStore()), { username: "", remember: true });
});

test("ticked sign-in keeps the name", () => {
  const store = memoryStore();
  saveRemembered(store, true, "planner01");
  assert.deepEqual(readRemembered(store), { username: "planner01", remember: true });
});

test("unticking stays unticked on the next open", () => {
  const store = memoryStore();
  saveRemembered(store, true, "planner01");
  saveRemembered(store, false, "planner01");
  assert.deepEqual(readRemembered(store), { username: "", remember: false });
});

test("blocked storage neither throws nor loses the default", () => {
  const blocked = {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("blocked");
    },
  };
  assert.deepEqual(readRemembered(blocked), { username: "", remember: true });
  assert.doesNotThrow(() => saveRemembered(blocked, true, "x"));
});
