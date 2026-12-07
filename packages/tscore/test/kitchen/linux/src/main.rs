// The kitchen core under the Rust host: test/native.ts linux builds this and runs it twice, the second time to read kept values.
mod kitchen_core {
    include!(concat!(env!("OUT_DIR"), "/kitchen_core.rs"));
}

use std::time::Duration;

use glib::prelude::*;
use kitchen_core::*;
use tscore::async_channel;

struct FakeDevice;

impl Device for FakeDevice {
    async fn unlock(&self, reason: String) -> Result<bool, tscore::CoreError> {
        glib::timeout_future(Duration::from_millis(if reason == "slow" { 300 } else { 10 })).await;
        Ok(true)
    }

    fn vibrate(&self, ms: f64) {
        println!("vibrate {ms}");
    }

    fn places(&self) -> async_channel::Receiver<Place> {
        let (sender, places) = async_channel::unbounded();
        let _ = sender.try_send(Place { lat: 1.0, lon: 2.0 });
        let _ = sender.try_send(Place { lat: 3.0, lon: 4.0 });
        places
    }
}

async fn until(what: &str, ok: impl Fn() -> bool) {
    for _ in 0..300 {
        if ok() {
            return println!("ok: {what}");
        }
        glib::timeout_future(Duration::from_millis(10)).await;
    }
    println!("FAILED: {what}");
    std::process::exit(1);
}

async fn check(core: KitchenCore) -> Result<(), tscore::CoreError> {
    core.open("kitchen").await?;
    let note = core.add_note("Milk").await?;
    until("addNote returns and count follows", || note.title == "Milk" && core.count() == 1.0).await;
    until("pending is back to false", || !core.add_note_status().pending()).await;

    let screen = core.notes_screen(&Filter::All);
    until("a model opens and gets its values", || screen.view().is_some() && screen.chosen() == Some(Filter::All)).await;
    screen.set_text("zzz".into());
    until("an input changes at once and derived values follow", || screen.text() == "zzz" && screen.can_clear() && screen.view() == Some(ListView::Empty { searching: true })).await;
    for letter in "abcdef".chars() {
        screen.set_text(format!("{}{letter}", screen.text()));
    }
    until("fast typing isn't overwritten by echoes", || screen.text() == "zzzabcdef").await;
    let cleared = screen.cleared();
    screen.clear().await?;
    until("a model action runs and its event arrives", || screen.text().is_empty()).await;
    println!("cleared: {}", cleared.recv().await.unwrap_or_default());
    screen.set_text("Mi".into());
    until("a list view", || matches!(screen.view(), Some(ListView::List { rows, .. }) if rows.len() == 1)).await;
    screen.set_property("text", "Mil");
    until("an input set as a GObject property", || screen.text() == "Mil").await;
    drop(screen);

    let slow = glib::spawn_future_local({
        let core = core.clone();
        async move { core.unlock("slow").await }
    });
    glib::timeout_future(Duration::from_millis(50)).await;
    let fast = core.unlock("fast").await?;
    match slow.await.expect("the slow call ran") {
        Ok(_) => {
            println!("FAILED: the older latest call should fail");
            std::process::exit(1);
        }
        Err(error) => println!("ok: older latest call failed as {}; newer answered {fast}; failure stays {:?}", error.code, core.unlock_status().failure().map(|failure| failure.code)),
    }

    core.watch_places().await?;
    glib::timeout_future(Duration::from_millis(100)).await;
    let place = core.r#where().await?;
    if place != Some(Place { lat: 3.0, lon: 4.0 }) {
        println!("FAILED: place {place:?}");
        std::process::exit(1);
    }
    println!("ok: stream's last place {place:?}");
    for url in ["https://example.com/api/../admin", "https://example.com/api/%2E%2E/admin", "https://example.com/apix"] {
        let code = core.reach(url).await?;
        if code != "refused" {
            println!("FAILED: {url} ended as {code}");
            std::process::exit(1);
        }
    }
    println!("ok: grants refuse URLs outside them");
    let cached = core.cached().await?;
    if cached != "1 1 2 retried 7 collected" {
        println!("FAILED: TanStack Query answered {cached}");
        std::process::exit(1);
    }
    println!("ok: TanStack Query caches, invalidates, retries, observes and collects");
    let stored = core.storage().await?;
    if stored != r#"a b,theme/dark,é% | {"a b":"2","missing":null} | null | 0 | 0.1.254.255 2 4 | 255.216.0.128 | hello again | a,note.txt | null | note.txt | 0 | refused"# {
        println!("FAILED: storage answered {stored}");
        std::process::exit(1);
    }
    println!("ok: kv keys, blobs and files");
    let crypto = core.cryptography().await?;
    if crypto != "sha ok ok ok ok | hmac ok true false 128 | gcm ok hello OperationError | pbkdf2 ok | hkdf ok AES-GCM | ecdsa true true false true ok ok | ecdh ok ok true | ed25519 ok true true ok | x25519 ok | rsa ok true true true | jose ok true true" {
        println!("FAILED: crypto answered {crypto}");
        std::process::exit(1);
    }
    println!("ok: crypto.subtle matches the known answers");
    let platform = core.platform().await?;
    if platform != "linux told" {
        println!("FAILED: platform answered {platform}");
        std::process::exit(1);
    }
    println!("ok: the core knows its platform, locale and time zone");

    core.run_background("sync", Duration::from_secs(2)).await?;
    until("a background task ran", || core.notes().last().is_some_and(|note| note.title == "from the background")).await;
    until("the core heard the network", || core.online()).await;
    core.set_active(false);
    until("the core heard the app go to the back", || !core.active()).await;
    core.set_active(true);
    until("the core heard the app come back", || core.active()).await;
    Ok(())
}

fn main() {
    let arguments: Vec<String> = std::env::args().collect();
    let storage = std::path::PathBuf::from(&arguments[1]);
    let core = KitchenCore::with_handlers(FakeDevice, tscore::Handlers { storage, app_version: env!("CARGO_PKG_VERSION").into(), ..Default::default() });
    println!("kept at start: {}", core.notes().len());
    if arguments.get(2).is_some_and(|argument| argument == "again") {
        return;
    }
    let linger = arguments.get(2).is_some_and(|argument| argument == "linger");
    let main_loop = glib::MainLoop::new(None, false);
    glib::spawn_future_local({
        let main_loop = main_loop.clone();
        async move {
            match check(core).await {
                Ok(()) if linger => {
                    println!("done");
                    glib::timeout_future_seconds(20).await;
                }
                Ok(()) => println!("done"),
                Err(error) => {
                    println!("FAILED: {} {}", error.code, error.message);
                    std::process::exit(1);
                }
            }
            main_loop.quit();
        }
    });
    main_loop.run();
}
