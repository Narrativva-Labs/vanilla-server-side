import { accessSync, constants, readFileSync, statSync } from "node:fs";
import { rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

export type PoppySession = { operator: string; sidHash: string; expires: number };
/** Only cookie digests and verified session metadata reach disk. No directory is created. */
export function createPoppySessions(directory?: string) {
  const sessions = new Map<string, PoppySession>();
  let file: string | undefined;
  let loaded = false;
  try {
    if (directory && statSync(directory).isDirectory()) {
      accessSync(directory, constants.W_OK);
      file = join(directory, "poppy-sessions.json");
    }
  } catch {
    /* No writable data directory: retain sessions in memory. */
  }
  if (file) {
    try {
      if (statSync(file).size > 4 * 1024 * 1024) throw new Error("oversized");
      const entries: unknown = JSON.parse(readFileSync(file, "utf8"));
      if (!entries || typeof entries !== "object" || Array.isArray(entries))
        throw new Error("invalid");
      loaded = true;
      for (const [idHash, value] of Object.entries(entries)) {
        const s = value as (Omit<PoppySession, "sidHash"> & { "sid-hash": string }) | null;
        if (
          /^[a-f0-9]{64}$/.test(idHash) &&
          s &&
          typeof s.operator === "string" &&
          /^[a-z0-9_]{1,24}$/.test(s.operator) &&
          /^[a-f0-9]{64}$/.test(s["sid-hash"]) &&
          Number.isFinite(s.expires) &&
          s.expires > Date.now() &&
          sessions.size < 10000
        )
          sessions.set(idHash, {
            operator: s.operator,
            sidHash: s["sid-hash"],
            expires: s.expires,
          });
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        console.warn("Poppy session file could not be loaded");
    }
  }
  let writing = Promise.resolve();
  const save = () => {
    if (!file) return writing;
    const target = file;
    writing = writing
      .then(async () => {
        await writeFile(
          target + ".tmp",
          JSON.stringify(
            Object.fromEntries(
              [...sessions].map(([key, session]) => [
                key,
                {
                  operator: session.operator,
                  "sid-hash": session.sidHash,
                  expires: session.expires,
                },
              ]),
            ),
          ),
          {
            mode: 0o600,
          },
        );
        await rename(target + ".tmp", target);
      })
      .catch(() => {
        console.warn("Poppy session file could not be saved");
      });
    return writing;
  };
  if (loaded) void save();
  return { sessions, save, flush: () => writing };
}
