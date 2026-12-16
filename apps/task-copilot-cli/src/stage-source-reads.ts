import { stat } from "node:fs/promises";

// No coarse-mtime freshness shortcuts: an atomic rename can preserve size and
// mtime, and an in-place rewrite can preserve the inode.
export async function fileRevision(path: string): Promise<string | null> {
  try {
    const { dev, ino, size, mtimeNs, ctimeNs } = await stat(path, { bigint: true });
    return [dev, ino, size, mtimeNs, ctimeNs].join(":");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

// Bound outstanding filesystem work, not just its promises. Preserve directory
// order so duplicate/conflict resolution never depends on which disk read won.
export async function readInOrder<T>(names: string[], read: (name: string) => Promise<T>): Promise<T[]> {
  const values: T[] = [];
  let index = 0;
  async function worker() {
    while (index < names.length) {
      const i = index++;
      values[i] = await read(names[i]!);
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, names.length) }, worker));
  return values;
}
