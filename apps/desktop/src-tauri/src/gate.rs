//! FIFO admission bounds expensive work; waiting workers do not run data engines.
use cassandra::execution::RuntimeLimits;
use std::{
    collections::VecDeque,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Condvar, Mutex,
    },
};

#[derive(Default)]
struct State {
    active: usize,
    waiting: VecDeque<String>,
    limit: usize,
}
#[derive(Default)]
pub struct WorkGate {
    state: Mutex<State>,
    changed: Condvar,
}
pub struct Permit(Arc<WorkGate>);
impl WorkGate {
    pub fn enqueue(&self, id: &str, limits: &RuntimeLimits) -> Result<(), String> {
        let mut s = self.state.lock().map_err(|_| "Scheduler unavailable")?;
        if s.waiting.len() >= limits.max_queued_jobs {
            return Err("Background job queue is full".into());
        }
        s.limit = limits.max_jobs;
        s.waiting.push_back(id.into());
        Ok(())
    }
    pub fn remove(&self, id: &str) {
        if let Ok(mut s) = self.state.lock() {
            s.waiting.retain(|v| v != id);
        }
        self.changed.notify_all();
    }
    pub fn notify(&self) {
        let _guard = self.state.lock();
        self.changed.notify_all();
    }
    pub fn acquire(
        self: &Arc<Self>,
        id: &str,
        cancel: &AtomicBool,
    ) -> Result<Option<Permit>, String> {
        let mut s = self.state.lock().map_err(|_| "Scheduler unavailable")?;
        loop {
            if cancel.load(Ordering::Relaxed) {
                s.waiting.retain(|v| v != id);
                self.changed.notify_all();
                return Ok(None);
            }
            if s.active < s.limit && s.waiting.front().is_some_and(|v| v == id) {
                s.waiting.pop_front();
                s.active += 1;
                return Ok(Some(Permit(self.clone())));
            }
            s = self.changed.wait(s).map_err(|_| "Scheduler unavailable")?;
        }
    }
}
impl Drop for Permit {
    fn drop(&mut self) {
        if let Ok(mut s) = self.0.state.lock() {
            s.active = s.active.saturating_sub(1);
        }
        self.0.changed.notify_all();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fifo_cancellation_and_capacity() {
        let gate = Arc::new(WorkGate::default());
        let limits = RuntimeLimits {
            memory_bytes: 1,
            temp_bytes: 1,
            max_jobs: 1,
            max_queued_jobs: 2,
        };
        gate.enqueue("a", &limits).unwrap();
        gate.enqueue("b", &limits).unwrap();
        assert!(gate.enqueue("c", &limits).is_err());
        let cancel = AtomicBool::new(false);
        let a = gate.acquire("a", &cancel).unwrap().unwrap();
        gate.enqueue("c", &limits).unwrap();
        let cancelled = AtomicBool::new(true);
        assert!(gate.acquire("b", &cancelled).unwrap().is_none());
        drop(a);
        assert!(gate.acquire("c", &cancel).unwrap().is_some());
    }
}
