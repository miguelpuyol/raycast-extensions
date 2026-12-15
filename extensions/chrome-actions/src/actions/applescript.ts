import { runAppleScript } from "@raycast/utils";
import { getBrowserName } from "./browser";

/**
 * Runs an AppleScript body and translates macOS Accessibility / Automation errors
 * into actionable messages instead of raw osascript error codes.
 *
 * The body runs inside `on run argv`. User input and preferences never become script source:
 * the browser name is available as `browserName` and `args` are available as `scriptArgs`
 * (a list of text, in order). Use `tell application browserName` in the body.
 */
export async function runChromeScript(body: string, args: string[] = []): Promise<string> {
  const script = `on run argv
  set browserName to item 1 of argv
  set scriptArgs to rest of argv
  using terms from application "Google Chrome"
${body}
  end using terms from
end run`;
  try {
    return await runAppleScript(script, [getBrowserName(), ...args]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("-1719") || message.includes("not allowed assistive access")) {
      throw new Error("Grant Accessibility permission to Raycast in System Settings > Privacy & Security");
    }
    if (message.includes("-1743") || message.includes("Not authorized to send Apple events")) {
      throw new Error(`Grant Automation permission for ${getBrowserName()} in System Settings > Privacy & Security`);
    }
    throw error;
  }
}
