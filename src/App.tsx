// A window: one tab per open document. Opens files (dialog, recent list, drag and drop,
// launch and the .pdf association, each as a new tab), closes them, hands tabs dragged out of
// the strip to another window or a new one, and shows the start screen.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { DocumentView, initialView, parseView } from "./DocumentView";
import { pathKey, Tabs, type Tab, type TabView } from "./doc/Tabs";
import { PdfError } from "./pdf/client";
import type { TextBoxInput } from "./pdf/engine/model";
import { baseName, platform, type ChosenFile, type OpenedFile } from "./platform";
import { Icon } from "./ui/Icon";
import { LogoMark } from "./ui/Logo";
import { Menu } from "./ui/Menu";
import { TabBar } from "./ui/TabBar";

/** The folder part of a path, for the second line of a recent file. */
const dirName = (path: string) => path.slice(0, Math.max(0, path.length - baseName(path).length - 1));

// one tab list for the window's lifetime (not per render: StrictMode double-invokes initializers).
// The tabs' stores leave the window title alone; the shown document sets it.
let sharedTabs: Tabs | null = null;
const getTabs = () =>
  (sharedTabs ??= new Tabs({
    writePdf: platform.writePdf,
    pickSavePath: platform.pickSavePath,
    addRecentFile: platform.addRecentFile,
    setTitle: () => {},
  }));

/** Ctrl + these zoom the shown document, never the UI itself */
const ZOOM_KEYS = new Set(["=", "+", "-", "0", "1", "2"]);

/** Saves the tabs' edits; if some could not be saved, asks before letting them go. */
async function settle(list: Tab[]): Promise<boolean> {
  const failed: string[] = [];
  for (const t of list) {
    const s = t.store.getState();
    if (s.dirty && !(await t.store.save())) failed.push(s.doc?.name ?? "untitled");
  }
  if (failed.length === 0) return true;
  return platform.ask(`Changes to ${failed.join(", ")} could not be saved. Close without saving them?`, "Close", "Cancel");
}

export function App() {
  const tabs = getTabs();
  const { tabs: list, activeId } = useSyncExternalStore(tabs.subscribe, tabs.getState);
  const active = list.find((t) => t.id === activeId) ?? null;
  const [recent, setRecent] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState(0);
  /** paths being opened, so a second request for the same file does not open it twice */
  const openingPaths = useRef(new Set<string>());

  /**
   * Opens a file as a new tab, or shows the tab that already has it. A file open in another
   * window is shown there instead, unless the host sent it here (`sent`: it already decided).
   * `view`: the page and zoom of a tab that comes from another window.
   */
  const openLoaded = useCallback(
    async (load: () => Promise<OpenedFile>, path: string | null, opts: { sent?: boolean; view?: TabView } = {}) => {
      if (path) {
        const existing = tabs.findByPath(path);
        if (existing) return tabs.activate(existing.id);
        if (openingPaths.current.has(pathKey(path))) return;
        openingPaths.current.add(pathKey(path));
        if (!opts.sent && (await platform.claimPaths([path]).catch(() => [path])).length === 0) {
          openingPaths.current.delete(pathKey(path));
          return;
        }
      }
      setOpening((n) => n + 1);
      setError(null);
      const tab = tabs.create(opts.view ?? initialView());
      try {
        const file = await load();
        await tab.store.open(file);
        tabs.add(tab);
        if (file.path) setRecent(await platform.addRecentFile(file.path));
      } catch (e) {
        tab.dispose();
        const reason = e instanceof PdfError ? e.message : `Could not open the file (${e instanceof Error ? e.message : String(e)})`;
        setError(path ? `${baseName(path)}: ${reason}` : reason);
        if (path && !(e instanceof PdfError)) setRecent(await platform.removeRecentFile(path));
      } finally {
        if (path) openingPaths.current.delete(pathKey(path));
        setOpening((n) => n - 1);
      }
    },
    [tabs],
  );

  const openPath = useCallback((path: string) => openLoaded(() => platform.readPath(path), path), [openLoaded]);

  // one after another, so the tabs come in order
  const openQueue = useRef<Promise<void>>(Promise.resolve());
  const enqueue = useCallback((open: () => Promise<void>) => {
    openQueue.current = openQueue.current.then(open);
  }, []);

  /** Several files at once: a tab each, in file name order. */
  const openChosen = useCallback(
    (files: ChosenFile[]) => {
      const sorted = [...files].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
      for (const f of sorted) enqueue(() => openLoaded(f.load, f.path));
    },
    [enqueue, openLoaded],
  );

  const pick = useCallback(async () => {
    const files = await platform.pickPdfs().catch((e: unknown) => {
      setError(String(e));
      return [];
    });
    openChosen(files);
  }, [openChosen]);

  /**
   * A tab was dragged away from the strip and let go. Its edits are saved first: the window
   * that takes it opens the file again (the undo history does not go along). A window's only
   * tab can join another window, not become a window of its own.
   */
  const detachTab = useCallback(
    async (tab: Tab, at?: [number, number]) => {
      tab.flush();
      const s = tab.store.getState();
      const path = s.doc?.path;
      if (!path) return "none";
      // not saved: the tab stays, with its save problem showing
      if (s.dirty && !(await tab.store.save())) return "none";
      const allowNew = tabs.getState().tabs.length > 1;
      const result = await platform.dropTab({ path, view: { ...tab.view } }, allowNew, at).catch((e: unknown) => {
        setError(`Could not move the tab (${e instanceof Error ? e.message : String(e)})`);
        return "none" as const;
      });
      if (result === "none") return result;
      tabs.remove(tab.id);
      if (tabs.getState().tabs.length === 0) platform.closeWindow();
      return result;
    },
    [tabs],
  );

  const closeTab = useCallback(
    async (tab: Tab) => {
      tab.flush();
      if (await settle([tab])) tabs.remove(tab.id);
    },
    [tabs],
  );

  // launch files and files opened while running, recent list, drag & drop, closing the window
  useEffect(() => {
    // again whenever the window comes forward: another window may have opened files meanwhile
    const load = () => void platform.recentFiles().then(setRecent);
    load();
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, []);
  useEffect(
    () => platform.onOpenRequest((r) => enqueue(() => openLoaded(() => platform.readPath(r.path), r.path, { sent: true, view: parseView(r.view) }))),
    [openLoaded, enqueue],
  );
  // the host knows which files are open here (also after Save As gave a tab another file)
  useEffect(() => {
    let last: string | null = null;
    const report = () => {
      const paths = tabs
        .getState()
        .tabs.map((t) => t.store.getState().doc?.path)
        .filter((p): p is string => !!p);
      const key = paths.join("\n");
      if (key === last) return;
      last = key;
      platform.setOpenFiles(paths);
    };
    report();
    const stops = list.map((t) => t.store.subscribe(report));
    return () => stops.forEach((stop) => stop());
  }, [tabs, list]);
  useEffect(() => platform.onFileDrop(openChosen), [openChosen]);
  useEffect(
    () =>
      platform.onCloseRequested(() => {
        tabs.active?.flush();
        return settle(tabs.getState().tabs);
      }),
    [tabs],
  );
  useEffect(() => {
    if (!active) platform.setTitle("typenote");
  }, [active]);

  // window shortcuts (never while an IME is composing)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      // reloading the page would drop the open tabs
      if (!import.meta.env.DEV && (e.key === "F5" || (e.ctrlKey && e.code === "KeyR"))) {
        e.preventDefault();
        return;
      }
      if (!e.ctrlKey || e.altKey) return;
      if (ZOOM_KEYS.has(e.key)) {
        e.preventDefault();
      } else if (e.code === "KeyO") {
        e.preventDefault();
        void pick();
      } else if (e.code === "KeyW") {
        e.preventDefault();
        if (tabs.active) void closeTab(tabs.active);
      } else if (e.key === "Tab" || e.key === "PageDown" || e.key === "PageUp") {
        e.preventDefault();
        tabs.cycle(e.key === "PageUp" || (e.key === "Tab" && e.shiftKey) ? -1 : 1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tabs, pick, closeTab]);

  // development hook for scripted checks (tools/): window.__typenote.store (the shown tab's), openPath(),
  // openPaths() (several at once, as from the dialog or a drop), detachTab(tab, [x, y]) (a tab let
  // go at a point of the screen, in physical pixels)
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    (window as unknown as { __typenote: unknown }).__typenote = {
      tabs,
      get store() {
        return tabs.active?.store ?? null;
      },
      openPath,
      detachTab,
      openPaths: (paths: string[]) => openChosen(paths.map((p) => ({ name: baseName(p), path: p, load: () => platform.readPath(p) }))),
      addTestBox: (patch: Partial<TextBoxInput> = {}) => {
        const t = tabs.active;
        return t?.store.putTextBox({ page: t.view.page, x: 60, y: 60, text: "테스트 상자 Test 123\n둘째 줄", size: 14, weight: "regular", color: [0.1, 0.2, 0.8], ...patch });
      },
    };
  }, [tabs, openPath, openChosen, detachTab]);

  const recentItem = (p: string) => (
    <button key={p} onClick={() => void openPath(p)} title={p}>
      <Icon name="file" />
      <span className="mi-label">
        {baseName(p)}
        <span className="mi-note">{dirName(p)}</span>
      </span>
    </button>
  );

  const toolbarStart = (
    <>
      <button className="icon-button" onClick={() => void pick()} title="Open (Ctrl+O)" aria-label="Open">
        <Icon name="open" />
      </button>
      <Menu label={<Icon name="recent" />} title="Recent files" disabled={recent.length === 0} wide>
        {recent.map(recentItem)}
      </Menu>
    </>
  );

  const notice = error && (
    <div className="error" role="alert">
      <Icon name="alert" size={16} />
      <span className="error-text">{error}</span>
      <button onClick={() => setError(null)}>Dismiss</button>
    </div>
  );

  return (
    <div className="app">
      {list.length > 0 && (
        <TabBar
          tabs={list}
          activeId={activeId}
          onActivate={(t) => tabs.activate(t.id)}
          onClose={(t) => void closeTab(t)}
          onMove={(t, i) => tabs.move(t.id, i)}
          onDetach={(t) => void detachTab(t)}
          onOpen={() => void pick()}
        />
      )}
      {active ? (
        <DocumentView key={active.id} tab={active} toolbarStart={toolbarStart} notice={notice} />
      ) : (
        <main className="start">
          {notice}
          <div className="start-body">
            <section className="start-hero">
              <LogoMark size={72} />
              <h1>typenote</h1>
              <p className="tagline">Type and highlight on PDFs, with Hangul that stays intact everywhere.</p>
              <button className="primary" onClick={() => void pick()} disabled={opening > 0}>
                <Icon name="open" />
                {opening > 0 ? "Opening…" : "Open PDF"}
                {opening === 0 && <kbd>Ctrl+O</kbd>}
              </button>
              <p className="drop-hint">
                <Icon name="drop" size={16} />
                or drop a PDF anywhere in this window
              </p>
            </section>
            {recent.length > 0 && (
              <section className="recent">
                <h2>Recent</h2>
                <ul>
                  {recent.map((p) => (
                    <li key={p}>{recentItem(p)}</li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        </main>
      )}
    </div>
  );
}
