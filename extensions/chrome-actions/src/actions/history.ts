import { executeSQL } from "@raycast/utils";
import { copyFile, mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { getUserDataDir } from "./browser";
import { listProfiles } from "./profiles";

export interface HistoryEntry {
  id: string;
  title: string;
  url: string;
  profile: string;
  lastVisit: Date;
}

/** Chrome stores times as microseconds since 1601-01-01. */
function fromChromeTime(microseconds: number): Date {
  return new Date(microseconds / 1000 - 11644473600000);
}

function sqlQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/**
 * Searches browsing history of every profile, newest first. Every word must match the title or URL.
 * The database is copied first because the browser keeps it locked while running.
 */
export async function searchHistory(query: string, limit = 25): Promise<HistoryEntry[]> {
  const words = query.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return [];
  }

  const conditions = words
    .map((word) => {
      const pattern = sqlQuote(`%${word}%`);
      return `(title LIKE ${pattern} OR url LIKE ${pattern})`;
    })
    .join(" AND ");
  const sql = `SELECT id, title, url, last_visit_time FROM urls WHERE ${conditions} AND url LIKE 'http%' ORDER BY last_visit_time DESC LIMIT ${limit};`;

  const entries: HistoryEntry[] = [];
  let failures = 0;
  let lastError: unknown;
  let attempted = 0;
  for (const profile of await listProfiles()) {
    const source = join(getUserDataDir(), profile.dir, "History");
    // Each call works in its own temporary directory, so concurrent searches never touch each other's copy.
    const workDir = await mkdtemp(join(tmpdir(), "chrome-actions-history-"));
    try {
      const copy = join(workDir, "History");
      attempted++;
      try {
        await copyFile(source, copy);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          attempted--;
          continue; // The profile has no history database.
        }
        throw error;
      }
      const rows = await executeSQL<{ id: number; title: string; url: string; last_visit_time: number }>(copy, sql);
      for (const row of rows) {
        entries.push({
          id: `${profile.dir}:${row.id}`,
          title: String(row.title || row.url),
          url: String(row.url),
          profile: profile.name,
          lastVisit: fromChromeTime(Number(row.last_visit_time)),
        });
      }
    } catch (error) {
      failures++;
      if (failures === 1) lastError = error;
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  }
  if (attempted > 0 && failures === attempted && entries.length === 0) {
    throw lastError instanceof Error ? lastError : new Error("Could not read browsing history");
  }

  const seen = new Set<string>();
  return entries
    .sort((a, b) => b.lastVisit.getTime() - a.lastVisit.getTime())
    .filter((entry) => {
      if (seen.has(entry.url)) {
        return false;
      }
      seen.add(entry.url);
      return true;
    })
    .slice(0, limit);
}
