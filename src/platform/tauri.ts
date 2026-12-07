import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ask, open, save } from "@tauri-apps/plugin-dialog";
import { baseName, isPdfName, SaveError, type ChosenFile, type FileStamp, type OpenedFile, type OpenRequest, type Platform, type SaveErrorKind, type TabDrop } from "./types";

async function readPath(path: string): Promise<OpenedFile> {
  const stamp = await invoke<FileStamp>("file_stamp", { path });
  const buffer = await invoke<ArrayBuffer>("read_pdf", { path });
  return { name: baseName(path), path, bytes: new Uint8Array(buffer), stamp };
}

const chosen = (path: string): ChosenFile => ({ name: baseName(path), path, load: () => readPath(path) });

/** Subscribes to a Tauri event source whose unlisten function arrives asynchronously. */
function subscribe(start: () => Promise<() => void>): () => void {
  let unlisten: (() => void) | null = null;
  let disposed = false;
  void start().then((u) => {
    if (disposed) u();
    else unlisten = u;
  });
  return () => {
    disposed = true;
    unlisten?.();
  };
}

export const tauriPlatform: Platform = {
  async pickPdfs() {
    const paths = await open({ multiple: true, directory: false, filters: [{ name: "PDF", extensions: ["pdf"] }] });
    return (paths ?? []).map(chosen);
  },
  readPath,
  async writePdf(path, bytes, expected) {
    const headers: Record<string, string> = { "x-path": encodeURIComponent(path) };
    if (expected) headers["x-stamp"] = JSON.stringify(expected);
    try {
      return await invoke<FileStamp>("write_pdf", bytes, { headers });
    } catch (e) {
      const err = e as { kind?: SaveErrorKind; message?: string };
      throw new SaveError(err.kind ?? "io", err.message ?? String(e));
    }
  },
  async pickSavePath(defaultPath) {
    return save({ defaultPath, filters: [{ name: "PDF", extensions: ["pdf"] }] });
  },
  ask: (message, ok, cancel) => ask(message, { title: "typenote", kind: "warning", okLabel: ok, cancelLabel: cancel }),
  onCloseRequested(handler) {
    return subscribe(() =>
      getCurrentWindow().onCloseRequested(async (event) => {
        if (!(await handler())) event.preventDefault();
      }),
    );
  },
  onOpenRequest(cb) {
    // the host keeps this window's requests until asked (open_requests), and pings when more arrive
    let active = true;
    const take = () =>
      void invoke<OpenRequest[]>("open_requests").then((requests) => {
        if (active) for (const r of requests) cb(r);
      });
    const stop = subscribe(async () => {
      const unlisten = await getCurrentWebviewWindow().listen("open-request", take);
      if (active) take();
      return unlisten;
    });
    return () => {
      active = false;
      stop();
    };
  },
  setOpenFiles(paths) {
    void invoke("set_open_files", { paths });
  },
  claimPaths: (paths) => invoke<string[]>("claim_paths", { paths }),
  dropTab: (request, allowNew, at) => invoke<TabDrop>("drop_tab", { request, allowNew, at: at ?? null }),
  closeWindow() {
    void getCurrentWindow().destroy();
  },
  recentFiles: () => invoke<string[]>("recent_files"),
  addRecentFile: (path) => invoke<string[]>("add_recent_file", { path }),
  removeRecentFile: (path) => invoke<string[]>("remove_recent_file", { path }),
  onFileDrop(cb) {
    return subscribe(() =>
      getCurrentWebview().onDragDropEvent((ev) => {
        if (ev.payload.type !== "drop") return;
        const files = ev.payload.paths.filter(isPdfName).map(chosen);
        if (files.length) cb(files);
      }),
    );
  },
  setTitle(title) {
    void getCurrentWindow().setTitle(title);
  },
};
