// Checks windows in the real app: a tab let go away from its strip becomes a window, on another
// window's strip it joins that window; files opened from outside go to the window used last, and
// a file that is open somewhere is shown there. Launches the debug build (dev server on 1420
// must be running) with the DevTools protocol on and talks to each window's page over CDP.
//   node tools/window-test.mjs <work dir>      (copies spike/out/test.pdf to a.pdf … e.pdf there)
// The windows take the focus while this runs (which window was used last is what it checks).
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";

const dir = path.resolve(process.argv[2] ?? "");
if (!process.argv[2]) throw new Error("usage: node tools/window-test.mjs <work dir>");
/** prints the mouse pointer's position in physical screen pixels */
const CURSOR_PS = `Add-Type @"
using System; using System.Runtime.InteropServices;
public static class Cur { [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p); public struct POINT { public int X; public int Y; } }
"@
[Cur]::SetProcessDPIAware() | Out-Null; $p = New-Object Cur+POINT; [Cur]::GetCursorPos([ref]$p) | Out-Null; "$($p.X),$($p.Y)"`;
const root = path.resolve(import.meta.dirname, "..");
const exe = path.join(root, "src-tauri", "target", "debug", "typenote.exe");
const file = Object.fromEntries(["a", "b", "c", "d", "e"].map((n) => [n, path.join(dir, `${n}.pdf`)]));
for (const p of Object.values(file)) fs.copyFileSync(path.join(root, "spike", "out", "test.pdf"), p);
const env = { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=9222" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const started = [];
/** starts the app; the first launch keeps running, later ones hand over and exit */
function launch(args) {
  const p = spawn(exe, args, { cwd: dir, env, stdio: "ignore" });
  started.push(p);
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve("running"), 3000);
    p.on("exit", (code) => {
      clearTimeout(t);
      resolve(`exited ${code}`);
    });
  });
}

async function pages() {
  try {
    const list = await (await fetch("http://127.0.0.1:9222/json")).json();
    return list.filter((t) => t.type === "page");
  } catch {
    return [];
  }
}

/** a CDP session with one window's page */
async function attach(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  let nextId = 1;
  const send = (method, params = {}) => {
    const id = nextId++;
    return new Promise((resolve) => {
      const on = (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.id !== id) return;
        ws.removeEventListener("message", on);
        resolve(msg.result);
      };
      ws.addEventListener("message", on);
      ws.send(JSON.stringify({ id, method, params }));
    });
  };
  const evaluate = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    return r?.result?.value ?? r?.exceptionDetails?.exception?.description;
  };
  return { id: target.id, send, evaluate, close: () => ws.close() };
}

const state = `({
  label: __TAURI_INTERNALS__.metadata.currentWindow.label,
  tabs: __typenote.tabs.getState().tabs.map((t) => (t.store.getState().dirty ? "*" : "") + (t.store.getState().doc?.name ?? "?")),
  shown: __typenote.store?.getState().doc?.name ?? null,
  page: __typenote.tabs.active?.view.page ?? null,
  boxes: __typenote.store?.getState().textBoxes.length ?? null,
  undo: __typenote.store?.getState().canUndo ?? null,
})`;
const sessions = [];
async function show(label) {
  const open = await pages();
  const out = [];
  for (const s of sessions) if (open.some((t) => t.id === s.id)) out.push(await s.evaluate(state));
  console.log(label.padEnd(58), `${open.length} window(s)`, JSON.stringify(out));
}
/** the window that appeared since the sessions were made */
async function newWindow() {
  let target;
  for (let i = 0; i < 40 && !target; i++) {
    target = (await pages()).find((t) => !sessions.some((s) => s.id === t.id));
    if (!target) await sleep(250);
  }
  if (!target) throw new Error("no new window");
  const s = await attach(target);
  sessions.push(s);
  for (let i = 0; i < 40 && !(await s.evaluate("typeof __typenote === 'object' && __typenote.tabs.getState().tabs.length > 0")); i++) await sleep(250);
  return s;
}
/** a point of a window in physical screen pixels, (x, y) CSS px from the top-left of its page */
const screenPoint = (s, x, y) =>
  s.evaluate(`__TAURI_INTERNALS__.invoke('plugin:window|inner_position', { label: __TAURI_INTERNALS__.metadata.currentWindow.label }).then((p) => [p.x + ${x} * devicePixelRatio, p.y + ${y} * devicePixelRatio])`);
const detach = (s, index, at) => s.evaluate(`__typenote.detachTab(__typenote.tabs.getState().tabs[${index}], ${JSON.stringify(at)})`);

try {
  console.log("launch a, b, c:", await launch([file.a, file.b, file.c]));
  const first = await attach((await (async () => { for (let i = 0; i < 40; i++) { const p = await pages(); if (p.length) return p; await sleep(250); } return []; })())[0]);
  sessions.push(first);
  await sleep(3000);
  await show("1 one window: a, b, c");

  // an unsaved edit on a's last page, then let its tab go over the page: a window of its own
  await first.evaluate("__typenote.tabs.activate(__typenote.tabs.getState().tabs[0].id)");
  await sleep(500);
  await first.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "End", code: "End", windowsVirtualKeyCode: 35 });
  await first.send("Input.dispatchKeyEvent", { type: "keyUp", key: "End", code: "End", windowsVirtualKeyCode: 35 });
  await sleep(500);
  await first.evaluate("__typenote.addTestBox().then(() => 'ok')");
  await show("2 a: last page, a box added (unsaved)");
  console.log("  let a's tab go over the page:", await detach(first, 0, await screenPoint(first, 300, 420)));
  const second = await newWindow();
  await sleep(1500);
  await show("3 a in its own window: same page, the box, no undo");
  console.log("  new window at", JSON.stringify(await second.evaluate("__TAURI_INTERNALS__.invoke('plugin:window|outer_position', { label: __TAURI_INTERNALS__.metadata.currentWindow.label })")), "drop point", JSON.stringify(await screenPoint(first, 300, 420)));

  console.log("launch d (the new window was used last):", await launch([file.d]));
  await sleep(2000);
  await show("4 d is a tab of the second window");

  console.log("launch b (open in the first window):", await launch([file.b]));
  await sleep(1500);
  await show("5 no new tab; the first window shows b");

  await second.evaluate(`__typenote.openPath(${JSON.stringify(file.c)}).then(() => 'ok')`);
  await sleep(1500);
  await show("6 opening c in the second window shows it in the first");

  console.log("launch e (the first window was used last):", await launch([file.e]));
  await sleep(2000);
  await show("7 e is a tab of the first window");

  // on the other window's strip: its tab
  console.log("  let d's tab go on the first window's strip:", await detach(second, 1, await screenPoint(first, 500, 20)));
  await sleep(2500);
  await show("8 d joined the first window");

  // a window's only tab: nowhere in particular nothing happens, on a strip it joins and the window closes
  console.log("  the only tab let go over its own page:", await detach(second, 0, await screenPoint(second, 300, 420)));
  await show("9 nothing changed");
  console.log("  the only tab let go on the first window's strip:", await detach(second, 0, await screenPoint(first, 500, 20)));
  await sleep(2500);
  await show("10 a joined the first window; the second closed");

  // the gesture itself: dragged down from the strip the tab comes loose, back on it it does not
  const tab0 = await first.evaluate(`(() => { const r = document.querySelector('.tabbar .tab').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
  const mouse = (type, x, y, buttons) => first.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons, clickCount: 1 });
  const loose = () => first.evaluate(`[!!document.querySelector('.tab.detaching'), !!document.querySelector('.tab-ghost')]`);
  await mouse("mouseMoved", tab0[0], tab0[1], 0);
  await mouse("mousePressed", tab0[0], tab0[1], 1);
  for (let k = 1; k <= 8; k++) {
    await mouse("mouseMoved", tab0[0] + 5 * k, tab0[1] + 15 * k, 1);
    await sleep(30);
  }
  console.log("  dragged 120px below the strip: detaching, ghost =", JSON.stringify(await loose()));
  await mouse("mouseMoved", tab0[0] + 40, tab0[1], 1);
  await sleep(50);
  console.log("  back on the strip:             detaching, ghost =", JSON.stringify(await loose()));
  await mouse("mouseReleased", tab0[0] + 40, tab0[1], 0);
  await sleep(500);
  await show("11 let go on the strip: still one window");

  // without a point the host uses the mouse pointer, wherever it is now: the new window's corner
  // is GRAB_OFFSET (110, 52 CSS px) up and left of it, unless the first window's strip is under it
  const cursor = execFileSync("powershell", ["-NoProfile", "-EncodedCommand", Buffer.from(CURSOR_PS, "utf16le").toString("base64")]).toString().trim();
  console.log("  a tab let go at the mouse pointer:", await detach(first, 0, undefined), "pointer at", cursor);
  if ((await pages()).length > 1) {
    const third = await newWindow();
    const pos = await third.evaluate("__TAURI_INTERNALS__.invoke('plugin:window|outer_position', { label: __TAURI_INTERNALS__.metadata.currentWindow.label }).then((p) => [p.x, p.y, devicePixelRatio])");
    console.log("  new window at", JSON.stringify(pos.slice(0, 2)), "expected about", JSON.stringify(cursor.split(",").map((v, i) => Math.round(v - [110, 52][i] * pos[2]))));
  }
  await show("12 a window at the pointer (or merged, if it was on a strip)");
} finally {
  for (const s of sessions) s.close();
  // only what this script started (never an installed copy the user is running)
  for (const p of started) if (p.exitCode === null) p.kill();
}
