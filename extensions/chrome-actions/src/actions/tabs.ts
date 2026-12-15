import { execFile } from "child_process";
import { promisify } from "util";
import { runChromeScript } from "./applescript";
import { getBrowserName } from "./browser";
import { ClosedTab, recordClosedTabs } from "./closed-log";
import { listProfiles } from "./profiles";
import { readTabSessionInfo } from "./session";

const execFileAsync = promisify(execFile);

export interface ChromeTab {
  id: number;
  windowId: number;
  title: string;
  url: string;
  /** Active tab of the front window. */
  isActive: boolean;
  /** Selected tab of its window (every window has one). */
  isVisible: boolean;
  /** Lives in an incognito (private) window. */
  isIncognito: boolean;
}

const FIELD_SEPARATOR = "\u001f";
const RECORD_SEPARATOR = "\u001e";

/** Lists every tab in every Google Chrome window. Returns an empty list when Chrome is not running. */
export async function listChromeTabs(): Promise<ChromeTab[]> {
  const output = await runChromeScript(`
    if application browserName is not running then return ""
    set fieldSeparator to ASCII character 31
    set recordSeparator to ASCII character 30
    set output to ""
    tell application browserName
      if (count of windows) is 0 then return ""
      set frontWindowId to (id of front window) as text
      set frontActiveTabId to ""
      try
        set frontActiveTabId to (id of active tab of front window) as text
      end try
      repeat with w in windows
        set windowId to (id of w) as text
        set isPrivate to "0"
        if mode of w is "incognito" then set isPrivate to "1"
        set visibleId to ""
        try
          set visibleId to (id of active tab of w) as text
        end try
        repeat with t in tabs of w
          set tabId to (id of t) as text
          set isAct to "0"
          if windowId is frontWindowId and tabId is frontActiveTabId then set isAct to "1"
          set isVis to "0"
          if tabId is visibleId then set isVis to "1"
          set output to output & tabId & fieldSeparator & windowId & fieldSeparator & isAct & fieldSeparator & isVis & fieldSeparator & isPrivate & fieldSeparator & (title of t) & fieldSeparator & (URL of t) & recordSeparator
        end repeat
      end repeat
    end tell
    return output
  `);

  return output
    .split(RECORD_SEPARATOR)
    .map((record) => record.split(FIELD_SEPARATOR))
    .filter((fields) => fields.length === 7)
    .map(([id, windowId, isAct, isVis, isPrivate, title, url]) => ({
      id: Number(id),
      windowId: Number(windowId),
      isActive: isAct === "1",
      isVisible: isVis === "1",
      isIncognito: isPrivate === "1",
      title: title.trim(),
      url: url.trim(),
    }))
    .filter((tab) => Number.isFinite(tab.id) && tab.url !== "");
}

/** Brings a tab to the front of its window and activates Google Chrome. */
export async function focusChromeTab({ id, windowId }: ChromeTab): Promise<void> {
  const result = await runChromeScript(
    `
    set targetWindowId to item 1 of scriptArgs
    set targetTabId to item 2 of scriptArgs
    tell application browserName
      repeat with w in windows
        if ((id of w) as text) is targetWindowId then
          set tabCount to count of tabs of w
          repeat with i from 1 to tabCount
            if ((id of tab i of w) as text) is targetTabId then
              set active tab index of w to i
              set index of w to 1
              activate
              return "ok"
            end if
          end repeat
        end if
      end repeat
      return "missing"
    end tell
  `,
    [String(windowId), String(id)],
  );

  if (result.trim() !== "ok") {
    throw new Error("That tab is no longer open");
  }
}

/** Closes a specific tab by window ID and tab ID, without recording it. */
async function closeTabWithoutLogging({ id, windowId }: ChromeTab): Promise<void> {
  const result = await runChromeScript(
    `
    if application browserName is not running then return "missing"
    set targetWindowId to item 1 of scriptArgs
    set targetTabId to item 2 of scriptArgs
    tell application browserName
      repeat with w in windows
        if ((id of w) as text) is targetWindowId then
          repeat with t in tabs of w
            if ((id of t) as text) is targetTabId then
              close t
              return "ok"
            end if
          end repeat
        end if
      end repeat
      return "missing"
    end tell
  `,
    [String(windowId), String(id)],
  );

  if (result.trim() !== "ok") {
    throw new Error("That tab is no longer open");
  }
}

/**
 * Closes tabs one by one and remembers each tab that was actually closed, so Restore Closed Tabs never lists
 * a tab that is still open. Tabs from private windows are never saved. Keeps going after a failure and reports
 * how many tabs could not be closed once it is done.
 */
export async function closeChromeTabs(tabs: ChromeTab[], reason = "Closed"): Promise<void> {
  if (tabs.length === 0) {
    return;
  }
  const info = await readTabSessionInfo().catch(() => new Map());
  const browser = getBrowserName();
  const now = Date.now();
  const closed: Omit<ClosedTab, "id">[] = [];
  let failed = 0;
  try {
    for (const tab of tabs) {
      try {
        await closeTabWithoutLogging(tab);
      } catch {
        failed++;
        continue;
      }
      if (!tab.isIncognito && /^https?:\/\//i.test(tab.url)) {
        closed.push({
          url: tab.url,
          title: tab.title,
          closedAt: now,
          reason,
          batchId: String(now),
          browser,
          profile: info.get(tab.id)?.profile,
        });
      }
    }
  } finally {
    await recordClosedTabs(closed);
  }
  if (failed > 0) {
    throw new Error(
      failed === tabs.length
        ? "Could not close the tabs; they may already be closed"
        : `Closed ${tabs.length - failed} of ${tabs.length} tabs; ${failed} could not be closed`,
    );
  }
}

/** Closes a single tab and remembers it. */
export async function closeChromeTab(tab: ChromeTab): Promise<void> {
  await closeChromeTabs([tab]);
}

/** Reopens URLs in the browser they were closed in, in the original profile when there are several. */
export async function reopenUrls(urls: string[], profile?: string, browser = getBrowserName()): Promise<void> {
  if (urls.length === 0) {
    return;
  }
  const multipleProfiles = (await listProfiles(browser)).length > 1;
  if (profile && multipleProfiles) {
    await execFileAsync("open", ["-na", browser, "--args", `--profile-directory=${profile}`, ...urls]);
  } else {
    await execFileAsync("open", ["-a", browser, ...urls]);
  }
}

/** Opens a URL (or Google search query) in Google Chrome. */
export async function openUrlInChrome(input: string): Promise<void> {
  const trimmed = input.trim();
  const isUrl = /^https?:\/\//i.test(trimmed) || (/^[^\s]+\.[^\s]{2,}$/.test(trimmed) && !trimmed.includes(" "));
  const target = isUrl
    ? /^https?:\/\//i.test(trimmed)
      ? trimmed
      : `https://${trimmed}`
    : `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`;
  await execFileAsync("open", ["-a", getBrowserName(), target]);
}

/** Turns typed text into a URL, or a Google search when it is not one. */
export function resolveNavigationTarget(input: string): string {
  const trimmed = input.trim();
  const hasScheme = /^https?:\/\//i.test(trimmed);
  const looksLikeHost = /^[^\s]+\.[^\s]{2,}$/.test(trimmed);
  return hasScheme
    ? trimmed
    : looksLikeHost
      ? `https://${trimmed}`
      : `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`;
}

/** Navigates one specific tab, found by its window and tab ID, to a URL or a Google search. */
export async function setTabUrl({ id, windowId }: ChromeTab, input: string): Promise<void> {
  const result = await runChromeScript(
    `
    set targetWindowId to item 1 of scriptArgs
    set targetTabId to item 2 of scriptArgs
    set targetUrl to item 3 of scriptArgs
    tell application browserName
      repeat with w in windows
        if ((id of w) as text) is targetWindowId then
          repeat with t in tabs of w
            if ((id of t) as text) is targetTabId then
              set URL of t to targetUrl
              return "ok"
            end if
          end repeat
        end if
      end repeat
      return "missing"
    end tell
  `,
    [String(windowId), String(id), resolveNavigationTarget(input)],
  );
  if (result.trim() !== "ok") {
    throw new Error("That tab is no longer open");
  }
}

function dedupeKey(url: string) {
  return url.split("#")[0].replace(/\/$/, "");
}

/** Closes tabs that share a URL (ignoring #fragments), keeping the active one or else the first. Returns how many were closed. */
export async function removeDuplicateTabs(): Promise<number> {
  const tabs = (await listChromeTabs()).filter((tab) => /^https?:\/\//i.test(tab.url));
  const groups = new Map<string, ChromeTab[]>();
  for (const tab of tabs) {
    const key = dedupeKey(tab.url);
    groups.set(key, [...(groups.get(key) ?? []), tab]);
  }
  const toClose: ChromeTab[] = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const keep = group.find((tab) => tab.isActive) ?? group[0];
    toClose.push(...group.filter((tab) => tab !== keep));
  }
  await closeChromeTabs(toClose, "Duplicates");
  return toClose.length;
}

/** Switches to an open tab that already has this URL (ignoring #fragments); otherwise opens it. */
export async function openOrFocusUrl(url: string): Promise<"focused" | "opened"> {
  const key = dedupeKey(url);
  const existing = (await listChromeTabs()).find((tab) => dedupeKey(tab.url) === key);
  if (existing) {
    await focusChromeTab(existing);
    return "focused";
  }
  await openUrlInChrome(url);
  return "opened";
}
