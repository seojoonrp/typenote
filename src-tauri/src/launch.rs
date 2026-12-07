//! PDFs to open: from the command line at launch, and from later launches (.pdf file
//! association, command line), which the single-instance plugin hands to the running app.
//! They open as tabs of the window used last (see `wins`).

use crate::wins;
use std::path::Path;
use tauri::AppHandle;

/// The arguments naming existing .pdf files, resolved against `cwd`.
pub fn pdf_args(args: impl IntoIterator<Item = String>, cwd: &Path) -> Vec<String> {
    args.into_iter()
        .map(|a| cwd.join(a))
        .filter(|p| p.extension().is_some_and(|e| e.eq_ignore_ascii_case("pdf")) && p.is_file())
        .map(|p| p.to_string_lossy().into_owned())
        .collect()
}

/// A second launch of the app: `args` are its command line (program first), `cwd` its folder.
pub fn on_second_instance(app: &AppHandle, args: Vec<String>, cwd: String) {
    wins::open_from_outside(app, pdf_args(args.into_iter().skip(1), Path::new(&cwd)));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_pdf_arguments_relative_to_cwd() {
        let dir = std::env::temp_dir().join(format!("typenote-test-args-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("a.PDF"), b"%PDF").unwrap();
        std::fs::write(dir.join("b.pdf"), b"%PDF").unwrap();
        let args = ["--flag", "missing.pdf", "a.PDF", "notes.txt", "b.pdf"].map(String::from);
        let found = pdf_args(args, &dir);
        assert_eq!(found, ["a.PDF", "b.pdf"].map(|n| dir.join(n).to_string_lossy().into_owned()));
        let abs = dir.join("b.pdf").to_string_lossy().into_owned();
        assert_eq!(pdf_args([abs.clone()], Path::new("C:\\elsewhere")), [abs]);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
