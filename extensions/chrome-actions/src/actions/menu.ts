import { runChromeScript } from "./applescript";

export interface MenuItemMatcher {
  /**
   * Key equivalent as reported by Accessibility: the character and the modifier flags
   * (0 = ⌘, 1 = ⇧⌘, 2 = ⌥⌘, 3 = ⌥⇧⌘, ...). Matching on it works in any Chrome language and
   * avoids sending keystrokes, so global shortcuts such as Arc's cannot intercept the action.
   */
  keyEquivalent?: { char: string; modifiers: number };
  /** Menu item titles to match, for items that have no key equivalent. */
  titles?: string[];
  /** Optional menu bar title (e.g. "Tab", "File", "View") to check first for speed. */
  menu?: string;
  /** Whether to launch Chrome if it is not currently running. Defaults to false. */
  launchIfClosed?: boolean;
}

export type MenuClickResult = "clicked" | "disabled" | "not found" | "not running";

/**
 * Clicks the first Google Chrome menu item matching a key equivalent or one of the titles.
 * Checks the hinted menu first (when provided) before scanning the remaining menus,
 * and refuses to click disabled items.
 */
export async function clickChromeMenuItem({
  keyEquivalent,
  titles = [],
  menu,
  launchIfClosed = false,
}: MenuItemMatcher): Promise<MenuClickResult> {
  const tryMenuBlock = (menuRef: string) => `
    repeat with menuItem in menu items of menu 1 of ${menuRef}
      set matched to false
      if keyChar is not "" then
        try
          if (value of attribute "AXMenuItemCmdChar" of menuItem) is keyChar and (value of attribute "AXMenuItemCmdModifiers" of menuItem) is keyModifiers then set matched to true
        end try
      end if
      if not matched and (count of titleList) > 0 then
        try
          if (name of menuItem) is in titleList then set matched to true
        end try
      end if
      if matched then
        if enabled of menuItem is false then return "disabled"
        click menuItem
        return "clicked"
      end if
    end repeat
  `;

  const fastPath = menu
    ? `
        if menuName is not "" then
          try
            set targetMenu to menu bar item menuName of menu bar 1
            ${tryMenuBlock("targetMenu")}
          end try
        end if
      `
    : "";

  const fallbackLoop = `
        repeat with menuBarItem in menu bar items of menu bar 1
          if menuName is "" or (name of menuBarItem) is not menuName then
            ${tryMenuBlock("menuBarItem")}
          end if
        end repeat
      `;

  // Everything variable is passed as an argument so it never becomes AppleScript source.
  const result = await runChromeScript(
    `
    set launchIfClosed to (item 1 of scriptArgs) is "1"
    set menuName to item 2 of scriptArgs
    set keyChar to item 3 of scriptArgs
    set keyModifiers to 0
    if (item 4 of scriptArgs) is not "" then set keyModifiers to (item 4 of scriptArgs) as integer
    set titleList to {}
    if (item 5 of scriptArgs) is not "" then
      set AppleScript's text item delimiters to linefeed
      set titleList to text items of (item 5 of scriptArgs)
      set AppleScript's text item delimiters to ""
    end if
    if not launchIfClosed and application browserName is not running then return "not running"
    tell application browserName to activate
    tell application "System Events"
      tell process browserName
        ${fastPath}
        ${fallbackLoop}
        return "not found"
      end tell
    end tell
  `,
    [
      launchIfClosed ? "1" : "0",
      menu ?? "",
      keyEquivalent?.char ?? "",
      keyEquivalent ? String(keyEquivalent.modifiers) : "",
      titles.join("\n"),
    ],
  );

  const trimmed = result.trim();
  if (trimmed === "clicked" || trimmed === "disabled" || trimmed === "not running") {
    return trimmed;
  }
  return "not found";
}
