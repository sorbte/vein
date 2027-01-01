import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";

export interface AppInfo {
  name: string;
  identifier: string;
  version: string;
  channel: string;
  shell: string;
  vault: string;
  hidden: boolean;
}

export const inDesktopShell = (): boolean => isTauri();

export async function readAppInfo(): Promise<AppInfo | null> {
  if (!inDesktopShell()) return null;
  try {
    return await invoke<AppInfo>("app_info");
  } catch (error) {
    console.error("Unable to read desktop app info", error);
    return null;
  }
}

export async function minimizeWindow(): Promise<void> {
  if (inDesktopShell()) await invoke("window_minimize");
}

export async function toggleMaximizeWindow(): Promise<boolean> {
  if (!inDesktopShell()) return false;
  return invoke<boolean>("window_toggle_maximize");
}

export async function isWindowMaximized(): Promise<boolean> {
  if (!inDesktopShell()) return false;
  return invoke<boolean>("window_is_maximized");
}

export async function setWindowFullscreen(fullscreen: boolean): Promise<void> {
  if (!inDesktopShell()) return;
  await invoke("window_set_fullscreen", { fullscreen });
}

/** Mirror the interface language to native chrome (window title, tray menu). */
export async function setShellLanguage(language: "zh-CN" | "en"): Promise<void> {
  if (!inDesktopShell()) return;
  try {
    await invoke("shell_set_language", { language });
  } catch (error) {
    console.error("Unable to update native chrome language", error);
  }
}

/**
 * Close only after the caller has already resolved unsaved edits. The native
 * close-requested listener in App also uses this path so Alt+F4 and the custom
 * caption button share one confirmation flow.
 */
export async function closeWindow(): Promise<void> {
  if (inDesktopShell()) {
    // `close()` emits another close-requested event, which our confirmation
    // listener would intercept again. `destroy()` is the documented forced
    // close after the user has already confirmed unsaved edits.
    await getCurrentWindow().destroy();
  }
}

/** Hide the native window while the tray-resident process keeps autosave/runtime alive. */
export async function hideMainWindow(): Promise<void> {
  if (inDesktopShell()) await invoke("hide_main_window");
}

/** Gracefully stop local runtime services and terminate the process. */
export async function quitApplication(): Promise<void> {
  if (inDesktopShell()) await invoke("quit_application");
}

export async function onTrayQuitRequested(handler: () => void): Promise<() => void> {
  if (!inDesktopShell()) return () => {};
  return listen("tray-quit-requested", () => handler());
}

/**
 * Persist a clearly-marked UI settings preview in the local app-config folder
 * and open it with the platform's text editor. This never writes the vault or
 * the runtime's real configuration; secret fields are masked by the caller.
 */
export async function openSettingsPreview(content: string): Promise<string | null> {
  if (!inDesktopShell()) return null;
  return invoke<string>("open_settings_preview", { content });
}

export async function onNativeResize(handler: () => void): Promise<() => void> {
  if (!inDesktopShell()) return () => {};
  return getCurrentWindow().onResized(handler);
}

export async function onNativeCloseRequested(
  handler: (event: { preventDefault: () => void }) => void,
): Promise<() => void> {
  if (!inDesktopShell()) return () => {};
  return getCurrentWindow().onCloseRequested(handler);
}
