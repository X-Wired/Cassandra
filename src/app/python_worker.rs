use crate::execution::ExecutionContext;
use anyhow::{Context, Result, ensure};
use serde::de::DeserializeOwned;
use std::{
    io::{BufRead, BufReader, Read, Write},
    path::Path,
    process::{Child, Command, Stdio},
    sync::mpsc::{RecvTimeoutError, sync_channel},
    thread,
    time::{Duration, Instant},
};

pub(super) const MAX_FRAME: usize = 1024 * 1024;

/// How long a worker may run once it has answered the handshake.
#[derive(Clone, Copy, Debug)]
pub(super) enum RunLimit {
    /// Fail when the whole exchange exceeds this duration.
    Total(Duration),
    /// Fail only when the worker sends nothing for this long, so long runs
    /// that keep reporting progress are not cut off.
    Idle(Duration),
}

#[derive(Clone, Copy, Debug)]
pub(super) struct Timeouts {
    pub start: Duration,
    pub run: RunLimit,
}

struct Worker(Child);

impl Drop for Worker {
    fn drop(&mut self) {
        if self.0.try_wait().ok().flatten().is_none() {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
}

/// Fails when the worker exceeded the limit for its current phase: the start
/// limit until the handshake, then the run limit while training.
fn check_time(
    timeouts: Timeouts,
    running: bool,
    since_start: Duration,
    since_message: Duration,
    label: &str,
) -> Result<()> {
    match (running, timeouts.run) {
        (false, _) => ensure!(since_start < timeouts.start, "The local {label} timed out"),
        (true, RunLimit::Total(limit)) => {
            ensure!(since_start < limit, "The local {label} timed out")
        }
        (true, RunLimit::Idle(limit)) => ensure!(
            since_message < limit,
            "The local {label} sent no progress for {} minutes",
            limit.as_secs() / 60
        ),
    }
    Ok(())
}

pub(super) fn exchange<T: DeserializeOwned + Send + 'static>(
    executable: &Path,
    script: Option<&Path>,
    job: Option<(&ExecutionContext, &str, Vec<u8>)>,
    timeouts: Timeouts,
    label: &str,
    mut accept: impl FnMut(T) -> Result<bool>,
) -> Result<()> {
    ensure!(
        executable.is_absolute() && executable.is_file(),
        "The local {label} is missing. Extract the full Cassandra desktop package."
    );
    let mut command = Command::new(executable);
    if let Some(script) = script {
        ensure!(
            script.is_absolute() && script.is_file(),
            "The local {label} script is missing"
        );
        command.args(["-I", "-B"]).arg(script);
    }
    command
        .arg(job.as_ref().map_or("--probe", |(_, mode, _)| *mode))
        .stdin(if job.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .env_remove("PYTHONPATH")
        .env_remove("PYTHONHOME");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    if let Some((ctx, _, _)) = &job {
        command.current_dir(&ctx.workspace.path);
        ctx.check()?;
    }
    let mut worker = Worker(
        command
            .spawn()
            .with_context(|| format!("Starting the local {label}"))?,
    );
    let stdout = worker
        .0
        .stdout
        .take()
        .context("Opening the Python response pipe")?;
    let (tx, rx) = sync_channel(8);
    thread::Builder::new()
        .name("python-responses".into())
        .spawn(move || {
            let mut reader = BufReader::new(stdout);
            loop {
                let mut line = Vec::new();
                let message = match (&mut reader)
                    .take((MAX_FRAME + 1) as u64)
                    .read_until(b'\n', &mut line)
                {
                    Ok(0) => break,
                    Ok(size) if size <= MAX_FRAME && line.ends_with(b"\n") => {
                        serde_json::from_slice::<T>(&line)
                            .context("Invalid response from the Python service")
                    }
                    _ => Err(anyhow::anyhow!(
                        "The Python service sent a truncated or oversized response"
                    )),
                };
                let failed = message.is_err();
                if tx.send(message).is_err() || failed {
                    break;
                }
            }
        })?;
    let context = if let Some((ctx, _, bytes)) = job {
        let mut stdin = worker
            .0
            .stdin
            .take()
            .context("Opening the Python request pipe")?;
        thread::Builder::new()
            .name("python-request".into())
            .spawn(move || {
                let _ = stdin.write_all(&bytes);
            })?;
        Some(ctx)
    } else {
        None
    };

    let started = Instant::now();
    let mut last_message = started;
    let mut ready = false;
    loop {
        if let Some(ctx) = context {
            ctx.check()?;
        }
        check_time(
            timeouts,
            ready && context.is_some(),
            started.elapsed(),
            last_message.elapsed(),
            label,
        )?;
        match rx.recv_timeout(Duration::from_millis(100)) {
            Ok(message) => {
                last_message = Instant::now();
                ready = accept(message?)?;
            }
            Err(RecvTimeoutError::Timeout) => continue,
            Err(RecvTimeoutError::Disconnected) => {
                if let Some(status) = worker.0.try_wait()? {
                    ensure!(
                        status.success(),
                        "The local {label} exited unexpectedly ({status})"
                    );
                    return Ok(());
                }
                thread::sleep(Duration::from_millis(25));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MINUTE: Duration = Duration::from_secs(60);

    fn timeouts(run: RunLimit) -> Timeouts {
        Timeouts { start: MINUTE, run }
    }

    #[test]
    fn start_limit_applies_until_the_handshake() {
        let limits = timeouts(RunLimit::Idle(60 * MINUTE));
        assert!(check_time(limits, false, MINUTE / 2, MINUTE / 2, "worker").is_ok());
        let error = check_time(limits, false, MINUTE, Duration::ZERO, "worker").unwrap_err();
        assert_eq!(error.to_string(), "The local worker timed out");
    }

    #[test]
    fn total_limit_counts_from_the_start() {
        let limits = timeouts(RunLimit::Total(60 * MINUTE));
        assert!(check_time(limits, true, 59 * MINUTE, Duration::ZERO, "worker").is_ok());
        assert!(check_time(limits, true, 60 * MINUTE, Duration::ZERO, "worker").is_err());
    }

    #[test]
    fn idle_limit_allows_long_runs_that_keep_reporting() {
        let limits = timeouts(RunLimit::Idle(60 * MINUTE));
        assert!(check_time(limits, true, 10 * 60 * MINUTE, 59 * MINUTE, "worker").is_ok());
        let error = check_time(limits, true, 61 * MINUTE, 60 * MINUTE, "worker").unwrap_err();
        assert_eq!(
            error.to_string(),
            "The local worker sent no progress for 60 minutes"
        );
    }
}
