use serde::Serialize;
use std::{
    io,
    process::Command,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Request {
    pub path: Option<String>,
    pub quick: bool,
}

#[derive(Debug, PartialEq)]
pub enum Launch {
    Window(Request),
    Host(&'static str),
}

pub fn parse(args: &[String]) -> Result<Launch, &'static str> {
    let (path, quick) = match args {
        [] => (None, false),
        [flag] if flag == "--background" => return Ok(Launch::Host("--background")),
        [flag] if flag == "--stop-background" => return Ok(Launch::Host("--stop-background")),
        [p] if !p.starts_with('-') => (Some(p), false),
        [flag, p] if flag == "--" || (flag == "--preview" && !p.starts_with('-')) => {
            (Some(p), flag == "--preview")
        }
        [flag, sep, p] if flag == "--preview" && sep == "--" => (Some(p), true),
        _ => return Err("Expected [--preview] [--] <file> or one background mode"),
    };
    if path.is_some_and(|p| p.trim().is_empty()) {
        return Err("Empty path");
    }
    Ok(Launch::Window(Request {
        path: path.cloned(),
        quick,
    }))
}

fn host_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

pub fn host(mode: &str) -> io::Result<()> {
    let exe = std::env::current_exe()?;
    let mut cmd = Command::new(exe.with_file_name("PreviewHost.exe"));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd.arg(mode).arg(exe);
    if mode == "--background" {
        let status = cmd.status()?;
        return if status.success() {
            Ok(())
        } else {
            Err(io::Error::other(format!("PreviewHost: {status}")))
        };
    }
    let _guard = host_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut child = cmd.spawn()?;
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        if let Some(status) = child.try_wait()? {
            return if status.success() {
                Ok(())
            } else {
                Err(io::Error::other(format!("PreviewHost: {status}")))
            };
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "PreviewHost timed out",
            ));
        }
        std::thread::sleep(Duration::from_millis(25));
    }
}

#[tauri::command]
pub async fn configure_preview(enabled: bool) -> Result<(), String> {
    super::worker(move || {
        host(if enabled { "--enable" } else { "--disable" }).map_err(|e| e.to_string())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shell_roundtrip() {
        let p = r"C:\媒体 空格 %1 & 图片.png";
        for (flags, quick) in [
            (vec![], false),
            (vec!["--"], false),
            (vec!["--preview"], true),
            (vec!["--preview", "--"], true),
        ] {
            let args = flags
                .into_iter()
                .chain([p])
                .map(String::from)
                .collect::<Vec<_>>();
            assert_eq!(
                parse(&args),
                Ok(Launch::Window(Request {
                    path: Some(p.into()),
                    quick
                }))
            );
        }
    }
    #[test]
    fn maintenance_never_opens_main() {
        for flag in ["--background", "--stop-background"] {
            assert_eq!(parse(&[flag.into()]), Ok(Launch::Host(flag)));
        }
        for flag in ["--preview", "--", "--bogus", ""] {
            assert!(parse(&[flag.into()]).is_err());
        }
        assert!(parse(&["one".into(), "two".into()]).is_err());
        assert!(parse(&["--preview".into(), "--bogus".into()]).is_err());
    }
}
