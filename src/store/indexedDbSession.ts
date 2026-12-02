import { createListWriter, readList } from "./indexedDbStorage";

export function createIndexedDbSession() {
  let writer: ReturnType<typeof createListWriter> | undefined;
  let generation = 0;
  let pending = 0;
  let unsaved = false;

  async function read() {
    const startedAt = generation;
    const eligible = pending === 0 && !unsaved;
    const record = await readList();

    return { startedAt, eligible, record };
  }

  function adopt(candidate: Awaited<ReturnType<typeof read>>) {
    if (
      !candidate.eligible ||
      candidate.startedAt !== generation ||
      pending > 0 ||
      unsaved
    ) {
      return false;
    }

    writer = createListWriter(candidate.record?.revision ?? null);
    generation += 1;
    return true;
  }

  async function save(value: string | null) {
    generation += 1;
    const writeGeneration = generation;
    unsaved = true;
    pending += 1;

    try {
      if (!writer) {
        throw new Error("Task storage has not been loaded");
      }

      const result = await writer(value);

      if (result.status === "saved" && writeGeneration === generation) {
        unsaved = false;
      }

      return result;
    } finally {
      pending -= 1;
    }
  }

  return { read, adopt, save };
}
