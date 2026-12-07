// The window's top strip: the mark, one tab per open document (name, unsaved dot, save problem,
// close) and a button that opens another file. Middle click closes a tab too. Tabs are dragged
// sideways to reorder them, and away from the strip to move them out of the window.
import { useRef, useSyncExternalStore, type PointerEvent as ReactPointerEvent } from "react";
import type { Tab } from "../doc/Tabs";
import { Icon } from "./Icon";
import { LogoMark } from "./Logo";

type Props = {
  tabs: Tab[];
  activeId: number | null;
  onActivate(tab: Tab): void;
  onClose(tab: Tab): void;
  onMove(tab: Tab, index: number): void;
  /** the tab was dragged away from the strip and let go (onto another window, or nowhere in particular) */
  onDetach(tab: Tab): void;
  onOpen(): void;
};

const DRAG_THRESHOLD_PX = 5;
/** this far above or below the strip (or outside the window), a dragged tab leaves it */
const DETACH_PX = 28;

export function TabBar({ tabs, activeId, onActivate, onClose, onMove, onDetach, onOpen }: Props) {
  const navRef = useRef<HTMLElement>(null);
  const live = useRef({ tabs, onMove, onDetach });
  live.current = { tabs, onMove, onDetach };

  /**
   * Press on a tab: it is shown at once (like Chrome); dragging it sideways moves it among the
   * others, the tab following the pointer and swapping places as it passes a neighbour's middle.
   * Dragged away from the strip it comes loose (a copy follows the pointer while that is over
   * the window); letting go there hands it to `onDetach`.
   */
  const press = (tab: Tab) => (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as Element).closest(".tab-close")) return;
    onActivate(tab);
    const el = e.currentTarget;
    // on the window, not captured by the tab: reordering moves the tab's node, which drops its
    // pointer capture. The strip itself captures, so the drag is followed outside the window too.
    const nav = navRef.current!;
    try {
      nav.setPointerCapture(e.pointerId);
    } catch {
      // not an active pointer (scripted events): the window listeners still follow it inside the window
    }
    const startX = e.clientX;
    const startY = e.clientY;
    const box = el.getBoundingClientRect();
    const grab = e.clientX - box.left;
    const grabY = e.clientY - box.top;
    let dragging = false;
    let away = false;
    let ghost: HTMLElement | null = null;
    const setAway = (on: boolean) => {
      if (on === away) return;
      away = on;
      el.classList.toggle("detaching", on);
      if (on) {
        el.style.transform = "";
        ghost = el.cloneNode(true) as HTMLElement;
        ghost.classList.remove("detaching", "dragging");
        ghost.classList.add("tab-ghost");
        ghost.style.width = `${el.offsetWidth}px`;
        document.body.append(ghost);
      } else {
        ghost?.remove();
        ghost = null;
      }
    };
    const move = (ev: PointerEvent) => {
      if (!dragging && Math.hypot(ev.clientX - startX, ev.clientY - startY) < DRAG_THRESHOLD_PX) return;
      dragging = true;
      el.classList.add("dragging");
      const strip = nav.getBoundingClientRect();
      setAway(ev.clientY < strip.top - DETACH_PX || ev.clientY > strip.bottom + DETACH_PX || ev.clientX < -DETACH_PX || ev.clientX > window.innerWidth + DETACH_PX);
      if (away) {
        ghost!.style.left = `${ev.clientX - grab}px`;
        ghost!.style.top = `${ev.clientY - grabY}px`;
        return;
      }
      const { tabs: list, onMove: moveTab } = live.current;
      const others = [...navRef.current!.querySelectorAll<HTMLElement>(".tab")].filter((t) => t !== el);
      const left = ev.clientX - grab;
      const mid = left + el.offsetWidth / 2;
      const index = others.filter((t) => {
        const r = t.getBoundingClientRect();
        return r.left + r.width / 2 < mid;
      }).length;
      if (list.findIndex((t) => t.id === tab.id) !== index) moveTab(tab, index);
      // follow the pointer from wherever the tab now sits
      el.style.transform = "";
      el.style.transform = `translateX(${left - el.getBoundingClientRect().left}px)`;
    };
    const end = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      if (nav.hasPointerCapture(e.pointerId)) nav.releasePointerCapture(e.pointerId);
      const detach = away && ev.type === "pointerup";
      setAway(false);
      el.style.transform = "";
      el.classList.remove("dragging");
      if (detach) live.current.onDetach(tab);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  };

  return (
    <nav className="tabbar" role="tablist" ref={navRef}>
      <span className="tabbar-mark">
        <LogoMark size={22} />
      </span>
      {tabs.map((t) => (
        <TabItem key={t.id} tab={t} active={t.id === activeId} onPress={press(t)} onClose={() => onClose(t)} />
      ))}
      <button className="tab-new" title="Open a PDF (Ctrl+O)" aria-label="Open a PDF" onClick={onOpen}>
        <Icon name="plus" size={16} />
      </button>
    </nav>
  );
}

function TabItem({ tab, active, onPress, onClose }: { tab: Tab; active: boolean; onPress(e: ReactPointerEvent<HTMLDivElement>): void; onClose(): void }) {
  const { doc, dirty, saveProblem } = useSyncExternalStore(tab.store.subscribe, tab.store.getState);
  const name = doc?.name ?? "…";
  return (
    <div
      role="tab"
      aria-selected={active}
      className={`tab${active ? " active" : ""}${dirty ? " dirty" : ""}`}
      title={doc?.path ?? name}
      onPointerDown={onPress}
      // middle button: no autoscroll, close on release
      onMouseDown={(e) => e.button === 1 && e.preventDefault()}
      onAuxClick={(e) => {
        if (e.button === 1) onClose();
      }}
    >
      {saveProblem ? (
        <span className="tab-problem" title={`Not saved: ${saveProblem.message}`}>
          <Icon name="alert" size={14} />
        </span>
      ) : (
        <span className="tab-icon">
          <Icon name="file" size={14} />
        </span>
      )}
      <span className="tab-name">{name}</span>
      <button
        className="tab-close"
        title={dirty ? "Unsaved changes · Close (Ctrl+W)" : "Close (Ctrl+W)"}
        aria-label={`Close ${name}`}
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
      >
        <span className="tab-dot" />
        <Icon name="close" size={14} />
      </button>
    </div>
  );
}
