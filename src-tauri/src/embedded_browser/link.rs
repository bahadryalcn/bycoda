//! Keeps one page connected to this computer's Host, and runs what the Host asks for.
//! Without the Host the person keeps a private page, and the connection is tried again.

use super::{
    native,
    protocol::{HostMessage, OpenPage, Profile},
    *,
};
use crate::remote::embedded_browser as remote;

pub(super) fn start(page: &Rc<Page>, url: &Url, profile_id: Option<String>) {
    let (window, id, scope) = (page.window.clone(), page.id, page.scope.clone());
    let mut life = page.ready.subscribe();
    let first = First {
        address: url.to_string(),
        profile_id,
    };
    tauri::async_runtime::spawn(async move {
        tokio::select! {
            () = connections(&window, id, &scope, first) => {}
            // The page is gone; dropping the connection tells the Host.
            () = async { while life.changed().await.is_ok() {} } => {}
        }
    });
}

#[derive(Clone)]
struct First {
    address: String,
    profile_id: Option<String>,
}

async fn connections(window: &Window, id: Uuid, scope: &Scope, first: First) {
    let mut pause = Duration::from_secs(1);
    loop {
        if let Ok(connection) = remote::connect(window.app_handle(), scope).await {
            let started = Instant::now();
            let (outbox, outgoing) = remote::outbox();
            let hello = first.clone();
            let greeted = with_page(window, id, move |page| {
                outbox.send(hello_message(page, &hello));
                page.link.replace(Some(outbox));
                Ok(())
            });
            if greeted.await.is_err() {
                return;
            }
            let key = (window.label().to_owned(), id);
            connection
                .run(outgoing, |text| {
                    let Some(message) = HostMessage::parse(&text) else {
                        return;
                    };
                    let key = key.clone();
                    let _ = window.run_on_main_thread(move || {
                        if let Some(page) = page(&key) {
                            receive(&page, message);
                        }
                    });
                })
                .await;
            let disconnected = with_page(window, id, |page| {
                page.link.take();
                native::release(page);
                Ok(())
            });
            if disconnected.await.is_err() {
                return;
            }
            if started.elapsed() > Duration::from_secs(10) {
                pause = Duration::from_secs(1);
            }
        }
        let alone = first.clone();
        if with_page(window, id, move |page| {
            stand_alone(page, alone);
            Ok(())
        })
        .await
        .is_err()
        {
            return;
        }
        tokio::time::sleep(pause).await;
        pause = (pause * 2).min(Duration::from_secs(10));
    }
}

fn hello_message(page: &Page, first: &First) -> String {
    let live = page
        .native()
        .and_then(|native| native::describe(page, &native));
    serde_json::json!({
        "type": "hello",
        "id": page.id,
        "address": *page.address.borrow(),
        "profile": first.profile_id,
        "page": live,
    })
    .to_string()
}

/// The first page without a Host: private, and for the person alone.
fn stand_alone(page: &Rc<Page>, first: First) {
    if page.native().is_some() || page.ready.borrow().is_some() {
        return;
    }
    if first
        .profile_id
        .is_some_and(|profile| profile != "isolated")
    {
        page.ready.send_replace(Some(Err(PROFILE.into())));
        return;
    }
    open(
        page,
        OpenPage {
            profile: Profile::Private,
            profile_id: None,
            url: Some(first.address),
            address: None,
            downloads: None,
            persistent_ids: None,
        },
        START_RETRIES,
    );
}

/// Right after a restart the engine's last process may still hold the profile folder.
const START_RETRIES: u8 = 5;

fn open(page: &Rc<Page>, options: OpenPage, retries: u8) {
    if native::open(page, options.clone()).is_ok() {
        return;
    }
    if retries == 0 {
        return failed(page);
    }
    let (window, id) = (page.window.clone(), page.id);
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(500)).await;
        let _ = with_page(&window, id, move |page| {
            open(page, options, retries - 1);
            Ok(())
        })
        .await;
    });
}

pub(super) fn failed(page: &Page) {
    if let Some(link) = page.link.borrow().as_ref() {
        link.send(serde_json::json!({"type": "openFailed"}).to_string());
    }
    page.ready.send_if_modified(|ready| {
        let first = ready.is_none();
        if first {
            *ready = Some(Err(FAILED.into()));
        }
        first
    });
}

fn receive(page: &Rc<Page>, message: HostMessage) {
    match message {
        HostMessage::Open(options) => open(page, options, START_RETRIES),
        HostMessage::Command(command) => native::command(page, command),
        HostMessage::Navigate(address) => {
            if let (Ok(url), Some(native)) = (address::parse(&address), page.native()) {
                let _ = native.load(url.as_str());
            }
        }
        HostMessage::Lock(locked) => native::lock(page, locked),
        HostMessage::Downloads(directory) => {
            if let Some(native) = page.native() {
                native.store_downloads(Some(directory));
            }
        }
        HostMessage::CancelDownload(guid) => native::cancel_download(page, &guid),
        HostMessage::Close(reason) => {
            if page.ready.borrow().is_none() {
                page.ready.send_replace(Some(Err(PROFILE.into())));
            } else if matches!(reason.as_str(), "agent" | "idle" | "replaced") {
                close(&page.key(), &reason);
            }
        }
    }
}
