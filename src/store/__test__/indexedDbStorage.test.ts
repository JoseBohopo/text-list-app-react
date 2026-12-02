import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createListWriter, readList, saveList } from "../indexedDbStorage";
import { createIndexedDbSession } from "../indexedDbSession";
import { createIndexedDbPersistence } from "../indexedDbPersistence";

function listValue(search: string): string {
  return JSON.stringify({
    state: {
      items: [],
      focusedIndex: 0,
      history: [],
      filters: { search, showCompleted: true },
    },
    version: 0,
  });
}

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it("detects concurrent writes with the same revision", async () => {
  const first = listValue("first");
  const second = listValue("second");

  const results = await Promise.all([
    saveList(null, first),
    saveList(null, second),
  ]);

  expect(results.map((result) => result.status).sort()).toEqual([
    "conflict",
    "saved",
  ]);

  const savedValue = results[0].status === "saved" ? first : second;
  const expected: unknown = JSON.parse(savedValue);
  expect(await readList()).toEqual({ revision: 1, value: expected });
});

it("saves rapid changes from one tab in order", async () => {
  const writer = createListWriter(null);
  const first = listValue("first");
  const second = listValue("second");

  const results = await Promise.all([writer(first), writer(second)]);

  expect(results).toEqual([
    { status: "saved", revision: 1 },
    { status: "saved", revision: 2 },
  ]);
  const expected: unknown = JSON.parse(second);
  expect(await readList()).toEqual({ revision: 2, value: expected });
});

it("rejects invalid saved data", async () => {
  await saveList(null, '{"invalid":true}');

  await expect(readList()).rejects.toThrow("Invalid saved task data");
});

it("blocks queued writes after a conflict", async () => {
  const saved = listValue("saved elsewhere");
  await saveList(null, saved);

  const staleWriter = createListWriter(null);
  const results = await Promise.all([
    staleWriter(listValue("first local change")),
    staleWriter(listValue("second local change")),
  ]);

  expect(results).toEqual([{ status: "conflict" }, { status: "conflict" }]);
  const expected: unknown = JSON.parse(saved);
  expect(await readList()).toEqual({ revision: 1, value: expected });
});

it("prevents stale writes after clearing the list", async () => {
  const writer = createListWriter(null);

  expect(await writer(listValue("saved"))).toEqual({
    status: "saved",
    revision: 1,
  });

  expect(await writer(null)).toEqual({
    status: "saved",
    revision: 2,
  });

  expect(await readList()).toEqual({ revision: 2, value: null });

  expect(await saveList(1, listValue("stale"))).toEqual({
    status: "conflict",
  });

  expect(await saveList(null, listValue("stale"))).toEqual({
    status: "conflict",
  });
});

it("does not adopt a read when a local change happens during it", async () => {
  const session = createIndexedDbSession();
  expect(session.adopt(await session.read())).toBe(true);

  const pendingRead = session.read();
  const pendingWrite = session.save(listValue("local change"));

  const candidate = await pendingRead;
  await expect(pendingWrite).resolves.toEqual({
    status: "saved",
    revision: 1,
  });

  expect(session.adopt(candidate)).toBe(false);
  expect(session.adopt(await session.read())).toBe(true);
});

it("does not adopt remote data after a local conflict", async () => {
  const session = createIndexedDbSession();
  expect(session.adopt(await session.read())).toBe(true);

  await saveList(null, listValue("remote change"));

  await expect(session.save(listValue("local change"))).resolves.toEqual({
    status: "conflict",
  });

  expect(session.adopt(await session.read())).toBe(false);
});

it("loads and saves through the Zustand adapter", async () => {
  const { storage, adoptRead } = createIndexedDbPersistence();

  expect(await storage.getItem("listStore")).toBeNull();
  expect(adoptRead()).toBe(true);

  const value = {
    state: {
      items: [],
      focusedIndex: 0,
      history: [],
      filters: { search: "saved", showCompleted: true },
    },
    version: 0,
  };

  expect(await storage.setItem("listStore", value)).toEqual({
    status: "saved",
    revision: 1,
  });

  expect(await storage.getItem("listStore")).toEqual(value);
  expect(adoptRead()).toBe(true);
});

it("rejects an adapter read made stale by a local save", async () => {
  const { storage, adoptRead } = createIndexedDbPersistence();

  await storage.getItem("listStore");
  expect(adoptRead()).toBe(true);

  const value = {
    state: {
      items: [],
      focusedIndex: 0,
      history: [],
      filters: { search: "local", showCompleted: true },
    },
    version: 0,
  };

  const pendingRead = storage.getItem("listStore");
  const pendingSave = storage.setItem("listStore", value);

  await pendingRead;
  await expect(pendingSave).resolves.toEqual({
    status: "saved",
    revision: 1,
  });

  expect(adoptRead()).toBe(false);

  expect(await storage.getItem("listStore")).toEqual(value);
  expect(adoptRead()).toBe(true);
});
