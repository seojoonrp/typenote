//! The app's windows. Each shows some documents as tabs; a tab dragged out of its strip becomes
//! a window of its own, or joins the window whose strip it is dropped on. This keeps track of
//! which window was used last (files opened from outside become its tabs), which files each
//! window has open (a file opens once: asking for it again shows its tab), and the documents
//! waiting for a window to pick them up (`open_requests`).

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, State, WebviewWindow, WebviewWindowBuilder};

/// The window made from tauri.conf.json at launch.
pub const MAIN: &str = "main";
/// Height of a window's tab strip, CSS px (styles.css `.tabbar`).
const STRIP_HEIGHT: f64 = 40.0;
/// Where a torn-off tab's new window goes relative to the pointer, CSS px: the pointer ends up
/// on the new window's first tab.
const GRAB_OFFSET: (f64, f64) = (110.0, 52.0);

/// A document for a window to open as a tab. `view`: its page and zoom when it comes from
/// another window's tab (opaque to the host).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct OpenRequest {
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub view: Option<serde_json::Value>,
}

impl OpenRequest {
    pub fn file(path: String) -> Self {
        Self { path, view: None }
    }
}

#[derive(Default)]
struct Inner {
    /// window labels, most recently focused first
    order: Vec<String>,
    /// the files each window has open, in comparable form
    open: HashMap<String, Vec<String>>,
    pending: HashMap<String, Vec<OpenRequest>>,
    /// for the next new window's label
    count: u32,
}

/// Comparable form of a Windows path (case-insensitive, either slash).
fn path_key(path: &str) -> String {
    path.replace('/', "\\").to_lowercase()
}

impl Inner {
    fn touch(&mut self, label: &str) {
        self.order.retain(|l| l != label);
        self.order.insert(0, label.to_string());
    }

    fn forget(&mut self, label: &str) {
        self.order.retain(|l| l != label);
        self.open.remove(label);
        self.pending.remove(label);
    }

    /// The window that has the file open.
    fn owner(&self, path: &str) -> Option<String> {
        let key = path_key(path);
        self.open.iter().find(|(_, files)| files.contains(&key)).map(|(label, _)| label.clone())
    }

    /// The window used last.
    fn recent(&self) -> String {
        self.order.first().cloned().unwrap_or_else(|| MAIN.to_string())
    }

    /// Queues each request for the window that has its file, else for the window used last.
    /// Returns the windows to notify, in the order they first got something.
    fn route(&mut self, requests: Vec<OpenRequest>) -> Vec<String> {
        let mut targets: Vec<String> = Vec::new();
        for r in requests {
            let label = self.owner(&r.path).unwrap_or_else(|| self.recent());
            self.pending.entry(label.clone()).or_default().push(r);
            if !targets.contains(&label) {
                targets.push(label);
            }
        }
        targets
    }
}

#[derive(Default)]
pub struct Windows(Mutex<Inner>);

impl Windows {
    pub fn focused(&self, label: &str) {
        self.0.lock().unwrap().touch(label);
    }

    pub fn closed(&self, label: &str) {
        self.0.lock().unwrap().forget(label);
    }

    /// Files for the first window to open once it is up (the launch arguments).
    pub fn at_launch(&self, paths: Vec<String>) {
        let mut inner = self.0.lock().unwrap();
        inner.pending.entry(MAIN.to_string()).or_default().extend(paths.into_iter().map(OpenRequest::file));
    }
}

fn notify(app: &AppHandle, labels: &[String]) {
    for label in labels {
        let _ = app.emit_to(label.as_str(), "open-request", ());
    }
}

fn bring_forward(app: &AppHandle, label: &str) {
    if let Some(w) = app.get_webview_window(label) {
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

/// Files opened from outside (another launch, the .pdf association): tabs of the window used
/// last, which comes forward. A file some window already has open goes to that window.
pub fn open_from_outside(app: &AppHandle, paths: Vec<String>) {
    let state = app.state::<Windows>();
    let (targets, recent) = {
        let mut inner = state.0.lock().unwrap();
        let targets = inner.route(paths.into_iter().map(OpenRequest::file).collect());
        (targets, inner.recent())
    };
    notify(app, &targets);
    bring_forward(app, targets.last().unwrap_or(&recent));
}

/// What is waiting for this window, each handed out once.
#[tauri::command]
pub fn open_requests(window: WebviewWindow, state: State<Windows>) -> Vec<OpenRequest> {
    state.0.lock().unwrap().pending.remove(window.label()).unwrap_or_default()
}

/// The window reports the files it has open.
#[tauri::command]
pub fn set_open_files(window: WebviewWindow, state: State<Windows>, paths: Vec<String>) {
    let keys = paths.iter().map(|p| path_key(p)).collect();
    state.0.lock().unwrap().open.insert(window.label().to_string(), keys);
}

/// Of `paths`, those this window should open itself. The others are open in another window:
/// that window comes forward and shows them instead.
#[tauri::command]
pub fn claim_paths(app: AppHandle, window: WebviewWindow, state: State<Windows>, paths: Vec<String>) -> Vec<String> {
    let me = window.label().to_string();
    let mut mine = Vec::new();
    let mut targets: Vec<String> = Vec::new();
    {
        let mut inner = state.0.lock().unwrap();
        for path in paths {
            match inner.owner(&path) {
                Some(other) if other != me => {
                    inner.pending.entry(other.clone()).or_default().push(OpenRequest::file(path));
                    if !targets.contains(&other) {
                        targets.push(other);
                    }
                }
                _ => mine.push(path),
            }
        }
    }
    notify(&app, &targets);
    if let Some(last) = targets.last() {
        bring_forward(&app, last);
    }
    mine
}

fn contains(pos: PhysicalPosition<i32>, width: f64, height: f64, at: (f64, f64)) -> bool {
    let (x, y) = (f64::from(pos.x), f64::from(pos.y));
    at.0 >= x && at.0 < x + width && at.1 >= y && at.1 < y + height
}

/// Is the point (physical screen px) inside the window, frame included?
fn over_window(w: &WebviewWindow, at: (f64, f64)) -> bool {
    if !w.is_visible().unwrap_or(false) || w.is_minimized().unwrap_or(true) {
        return false;
    }
    match (w.outer_position(), w.outer_size()) {
        (Ok(pos), Ok(size)) => contains(pos, f64::from(size.width), f64::from(size.height), at),
        _ => false,
    }
}

/// Is the point on the window's tab strip (anywhere in the page when it has no tab yet)?
fn over_strip(w: &WebviewWindow, at: (f64, f64), has_tabs: bool) -> bool {
    match (w.inner_position(), w.inner_size(), w.scale_factor()) {
        (Ok(pos), Ok(size), Ok(scale)) => {
            let height = if has_tabs { STRIP_HEIGHT * scale } else { f64::from(size.height) };
            contains(pos, f64::from(size.width), height, at)
        }
        _ => false,
    }
}

/// A tab was dragged out of this window's strip and let go. On another window's strip it becomes
/// that window's tab ("merged"); anywhere else it gets a window of its own there ("detached"),
/// unless `allow_new` is false (the window's only tab: a new window would be the same thing).
/// "none": the tab stays where it was. `at`: the drop point in physical screen px, the mouse
/// pointer when absent.
#[tauri::command]
pub async fn drop_tab(app: AppHandle, window: WebviewWindow, request: OpenRequest, allow_new: bool, at: Option<(f64, f64)>) -> Result<String, String> {
    let at = match at {
        Some(p) => p,
        None => {
            let p = app.cursor_position().map_err(|e| e.to_string())?;
            (p.x, p.y)
        }
    };
    let source = window.label().to_string();
    let state = app.state::<Windows>();
    let (order, with_tabs) = {
        let inner = state.0.lock().unwrap();
        let with_tabs: Vec<String> = inner.open.iter().filter(|(_, files)| !files.is_empty()).map(|(l, _)| l.clone()).collect();
        (inner.order.clone(), with_tabs)
    };
    // the frontmost window under the point decides (focus order stands in for stacking order);
    // the dragged tab's own window is in front of the others while it is dragged
    let mut target = None;
    if !over_window(&window, at) {
        for label in order.iter().filter(|l| **l != source) {
            let Some(w) = app.get_webview_window(label) else { continue };
            if over_window(&w, at) {
                if over_strip(&w, at, with_tabs.contains(label)) {
                    target = Some(label.clone());
                }
                break;
            }
        }
    }
    if let Some(label) = target {
        state.0.lock().unwrap().pending.entry(label.clone()).or_default().push(request);
        notify(&app, std::slice::from_ref(&label));
        bring_forward(&app, &label);
        return Ok("merged".into());
    }
    if !allow_new {
        return Ok("none".into());
    }

    // a window like the first one, the size of the one the tab came from, under the pointer
    let label = {
        let mut inner = state.0.lock().unwrap();
        inner.count += 1;
        let label = format!("w{}", inner.count);
        inner.pending.insert(label.clone(), vec![request]);
        label
    };
    let mut config = app.config().app.windows.first().cloned().ok_or("no window configuration")?;
    config.label = label.clone();
    config.visible = false;
    let scale = window.scale_factor().unwrap_or(1.0);
    if let Ok(size) = window.inner_size() {
        config.width = f64::from(size.width) / scale;
        config.height = f64::from(size.height) / scale;
    }
    let built = WebviewWindowBuilder::from_config(&app, &config).and_then(|b| b.build());
    let w = match built {
        Ok(w) => w,
        Err(e) => {
            state.0.lock().unwrap().forget(&label);
            return Err(e.to_string());
        }
    };
    let mut x = at.0 - GRAB_OFFSET.0 * scale;
    let mut y = at.1 - GRAB_OFFSET.1 * scale;
    // keep the title bar reachable
    if let Ok(Some(monitor)) = app.monitor_from_point(at.0, at.1) {
        let (mx, my) = (f64::from(monitor.position().x), f64::from(monitor.position().y));
        x = x.max(mx - GRAB_OFFSET.0 * scale);
        y = y.max(my);
    }
    let _ = w.set_position(PhysicalPosition::new(x.round() as i32, y.round() as i32));
    let _ = w.show();
    let _ = w.set_focus();
    Ok("detached".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn req(path: &str) -> OpenRequest {
        OpenRequest::file(path.into())
    }

    #[test]
    fn files_from_outside_go_to_the_window_used_last() {
        let mut inner = Inner::default();
        inner.touch("main");
        inner.touch("w1");
        assert_eq!(inner.route(vec![req("C:\\a.pdf"), req("C:\\b.pdf")]), ["w1"]);
        assert_eq!(inner.pending["w1"], [req("C:\\a.pdf"), req("C:\\b.pdf")]);
        inner.touch("main");
        assert_eq!(inner.route(vec![req("C:\\c.pdf")]), ["main"]);
    }

    #[test]
    fn a_file_that_is_open_goes_to_its_window() {
        let mut inner = Inner::default();
        inner.touch("main");
        inner.touch("w1");
        inner.open.insert("main".into(), vec![path_key("C:/Docs/A.pdf")]);
        assert_eq!(inner.route(vec![req("c:\\docs\\a.PDF"), req("C:\\b.pdf")]), ["main", "w1"]);
        assert_eq!(inner.pending["main"], [req("c:\\docs\\a.PDF")]);
        assert_eq!(inner.pending["w1"], [req("C:\\b.pdf")]);
    }

    #[test]
    fn a_closed_window_is_forgotten() {
        let mut inner = Inner::default();
        inner.touch("main");
        inner.touch("w1");
        inner.open.insert("w1".into(), vec![path_key("C:\\a.pdf")]);
        inner.forget("w1");
        assert_eq!(inner.recent(), "main");
        assert_eq!(inner.owner("C:\\a.pdf"), None);
        // with no window known yet, the first one
        inner.forget("main");
        assert_eq!(inner.recent(), MAIN);
    }

    #[test]
    fn requests_carry_a_view_only_when_they_have_one() {
        assert_eq!(serde_json::to_string(&req("a.pdf")).unwrap(), r#"{"path":"a.pdf"}"#);
        let r: OpenRequest = serde_json::from_str(r#"{"path":"a.pdf","view":{"page":3}}"#).unwrap();
        assert_eq!(r.view.unwrap()["page"], 3);
    }
}
