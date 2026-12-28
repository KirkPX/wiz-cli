import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, rename, rm, rmdir, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { credentialsFilePath } from "./auth.js";
import { ConfigError } from "./errors.js";

function processIsGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

async function release(lock: string, owner: string): Promise<void> {
  // Only the process that removed this exact owner can remove its directory.
  // A successor may already have put its own nonempty directory at this path.
  try {
    await unlink(join(lock, owner));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  try {
    await rmdir(lock);
  } catch (error) {
    if (!["ENOENT", "ENOTEMPTY", "EEXIST", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
  }
}

export async function withSessionLock<T>(work: () => Promise<T> | T): Promise<T> {
  const lock = `${credentialsFilePath()}.session-lock`;
  await mkdir(dirname(lock), { recursive: true, mode: 0o700 });
  const candidate = await mkdtemp(join(dirname(lock), ".wiz-session-"));
  const owner = `${process.pid}-${randomUUID()}`;
  let acquired = false;
  try {
    await writeFile(join(candidate, owner), "", { mode: 0o600 });
    const deadline = Date.now() + 6 * 60_000;
    while (!acquired) {
      try {
        // Publish a nonempty directory so there is never an ownerless new lock.
        await rename(candidate, lock);
        acquired = true;
      } catch (error) {
        if (!["EEXIST", "ENOTEMPTY", "EPERM", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
        const owners = await readdir(lock).catch((cause: NodeJS.ErrnoException) => {
          if (cause.code === "ENOENT") return [];
          throw cause;
        });
        if (!owners.length) {
          // Windows cannot rename over an empty directory left by a prior release.
          await rmdir(lock).catch((cause: NodeJS.ErrnoException) => {
            if (!["ENOENT", "ENOTEMPTY", "EEXIST", "EPERM"].includes(cause.code ?? "")) throw cause;
          });
        }
        for (const entry of owners) {
          const match = /^(\d+)-[a-f0-9-]+$/.exec(entry);
          if (match && processIsGone(Number(match[1]))) await release(lock, entry);
        }
        if (Date.now() >= deadline) throw new ConfigError("Another WiZ command is still handling sign-in.");
        await delay(80);
      }
    }
    return await work();
  } finally {
    if (acquired) await release(lock, owner);
    else await rm(candidate, { recursive: true, force: true });
  }
}
