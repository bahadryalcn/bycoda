//! Actual blocking work owns admission; observing IPC is a detachable waiter.
use super::NativeWriteAdmission;

pub(crate) fn run<T: Send + 'static>(
    admission: NativeWriteAdmission,
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> impl std::future::Future<Output = Result<T, String>> + Send {
    // Schedule now rather than inside the returned future. A dropped waiter
    // cannot cancel work whose effect is still running.
    let worker = tauri::async_runtime::spawn_blocking(move || admission.finish(work()));
    async move { worker.await.map_err(|error| error.to_string())? }
}
