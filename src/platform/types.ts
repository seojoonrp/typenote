/** Size + modification time when the file was opened or last saved (detects outside changes). */
export type FileStamp = { size: number; modified: number };

export type OpenedFile = { name: string; path: string | null; bytes: Uint8Array; stamp: FileStamp | null };

/** A file the user chose (dialog, drop), not read yet. */
export type ChosenFile = { name: string; path: string | null; load(): Promise<OpenedFile> };

/**
 * A document for this window to open as a tab. `view`: its page and zoom, when the tab comes
 * from another window (the host passes it along unread).
 */
export type OpenRequest = { path: string; view?: unknown };

/** What became of a tab dragged out of its strip: another window's tab, a window of its own, or nothing. */
export type TabDrop = "merged" | "detached" | "none";

export type SaveErrorKind = "locked" | "conflict" | "readonly" | "io";
export class SaveError extends Error {
  constructor(
    readonly kind: SaveErrorKind,
    message: string,
  ) {
    super(message);
  }
}

/** What the UI needs from the host. Tauri in the app; a browser fallback for development. */
export interface Platform {
  /** The open dialog; several files can be chosen. */
  pickPdfs(): Promise<ChosenFile[]>;
  readPath(path: string): Promise<OpenedFile>;
  /**
   * Replaces the file with `bytes` (temp file + rename). With `expected`, refuses with a
   * "conflict" SaveError if the file on disk no longer matches it. Returns the new stamp.
   */
  writePdf(path: string, bytes: Uint8Array, expected: FileStamp | null): Promise<FileStamp>;
  pickSavePath(defaultPath: string): Promise<string | null>;
  /** A yes/no question; resolves true for the ok button. */
  ask(message: string, ok: string, cancel: string): Promise<boolean>;
  /** Runs before the window closes; returning false keeps it open. Returns an unsubscribe function. */
  onCloseRequested(handler: () => Promise<boolean>): () => void;
  /**
   * PDFs for this window to open as tabs: the launch files, files opened through the file
   * association while the app runs, files asked for in another window that are open here, and
   * tabs dragged here from another window. Returns an unsubscribe function.
   */
  onOpenRequest(cb: (request: OpenRequest) => void): () => void;
  /** Tells the host which files this window has open, so they open nowhere else. */
  setOpenFiles(paths: string[]): void;
  /**
   * Of `paths`, those this window should open itself. The others are open in another window,
   * which comes forward and shows them instead.
   */
  claimPaths(paths: string[]): Promise<string[]>;
  /**
   * A tab dragged out of the strip was let go: on another window's strip it becomes that
   * window's tab, elsewhere it gets a window of its own there (only if `allowNew`). The caller
   * removes its tab unless the answer is "none". `at`: the drop point in physical screen pixels
   * (the mouse pointer when absent).
   */
  dropTab(request: OpenRequest, allowNew: boolean, at?: [number, number]): Promise<TabDrop>;
  /** Closes this window without asking (it has nothing left to save). */
  closeWindow(): void;
  recentFiles(): Promise<string[]>;
  addRecentFile(path: string): Promise<string[]>;
  removeRecentFile(path: string): Promise<string[]>;
  /** Subscribes to PDFs dropped on the window; returns an unsubscribe function. */
  onFileDrop(cb: (files: ChosenFile[]) => void): () => void;
  setTitle(title: string): void;
}

export const baseName = (path: string) => path.split(/[\\/]/).pop() || path;
export const isPdfName = (name: string) => /\.pdf$/i.test(name);
