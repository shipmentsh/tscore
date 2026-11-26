use std::cell::{Cell, OnceCell};
use std::rc::Rc;

use adw::prelude::*;
use gtk::glib;

mod hello_core {
    include!(concat!(env!("OUT_DIR"), "/hello_core.rs"));
}

use hello_core::{HelloCore, Launches};

fn main() -> glib::ExitCode {
    let app = adw::Application::builder().application_id("dev.tscore.Hello").build();
    let core = Rc::new(OnceCell::new());
    app.connect_activate(move |app| open_window(app, core.get_or_init(|| HelloCore::new(tscore::Handlers::default()))));
    app.run()
}

/// Every window shows the one core, so its states are the same in each.
fn open_window(app: &adw::Application, core: &HelloCore) {
    let page = gtk::Box::builder().orientation(gtk::Orientation::Vertical).spacing(24).margin_top(24).margin_bottom(24).build();
    let failure = gtk::Label::builder().wrap(true).xalign(0.0).selectable(true).css_classes(["error", "monospace"]).build();

    let greet = adw::PreferencesGroup::builder().title("Greet").build();
    let name = adw::EntryRow::builder().title("Name").show_apply_button(true).build();
    let greeting = adw::ActionRow::builder().title("Not greeted yet").build();
    greet.add(&name);
    greet.add(&greeting);
    {
        let (core, failure) = (core.clone(), failure.clone());
        name.connect_apply(move |name| greet_now(&core, name, &greeting, &failure));
    }

    let sqlite = adw::PreferencesGroup::builder().title("SQLite").build();
    let launches = adw::ActionRow::builder().title("Launches").build();
    sqlite.add(&launches);
    core.bind_property("launches", &launches, "subtitle").transform_to(|_, launches: glib::BoxedAnyObject| launches.borrow::<Option<Launches>>().as_ref().map(describe)).sync_create().build();

    let secrets = adw::PreferencesGroup::builder().title("Secret Service").build();
    let saved = adw::ActionRow::builder().title("Saved token").subtitle("none").build();
    let token = adw::EntryRow::builder().title("New token").show_apply_button(true).build();
    secrets.add(&saved);
    secrets.add(&token);
    show_token(core, &saved, &failure);
    {
        let (core, failure) = (core.clone(), failure.clone());
        token.connect_apply(move |token| save_token(&core, token, &saved, &failure));
    }

    let socket = adw::PreferencesGroup::builder().title("WebSocket").build();
    let server = adw::ActionRow::builder().title("Server").build();
    let connect = gtk::Button::builder().label("Connect").valign(gtk::Align::Center).build();
    let say = adw::EntryRow::builder().title("Say something").show_apply_button(true).build();
    let messages = gtk::ListBox::builder().css_classes(["boxed-list"]).selection_mode(gtk::SelectionMode::None).build();
    server.add_suffix(&connect);
    socket.add(&server);
    socket.add(&say);
    core.bind_property("connected", &server, "subtitle").transform_to(|_, connected: bool| Some(if connected { "connected" } else { "not connected" })).sync_create().build();
    core.bind_property("connected", &connect, "visible").invert_boolean().sync_create().build();
    core.bind_property("connected", &say, "visible").sync_create().build();
    {
        let (core, failure) = (core.clone(), failure.clone());
        connect.connect_clicked(move |_| {
            let core = core.clone();
            run(&failure, async move { core.connect("ws://localhost:3600").await });
        });
    }
    {
        let (core, failure) = (core.clone(), failure.clone());
        say.connect_apply(move |say| {
            let (core, say) = (core.clone(), say.clone());
            run(&failure, async move {
                core.say(&say.text()).await?;
                say.set_text("");
                Ok(())
            });
        });
    }
    let show_messages = {
        let messages = messages.clone();
        move |core: &HelloCore| {
            let list = core.messages();
            messages.remove_all();
            for message in &list {
                messages.append(&adw::ActionRow::builder().title(&message.text).build());
            }
            messages.set_visible(!list.is_empty());
        }
    };
    show_messages(core);
    let showing = Cell::new(Some(core.connect_messages_notify(show_messages)));

    let buttons = gtk::Box::new(gtk::Orientation::Horizontal, 12);
    let fail = gtk::Button::builder().label("Throw in TypeScript").css_classes(["destructive-action"]).build();
    let another = gtk::Button::with_label("New window");
    buttons.append(&fail);
    buttons.append(&another);
    {
        let (core, failure) = (core.clone(), failure.clone());
        fail.connect_clicked(move |_| {
            let core = core.clone();
            run(&failure, async move { core.fail().await });
        });
    }
    {
        let (app, core) = (app.clone(), core.clone());
        another.connect_clicked(move |_| open_window(&app, &core));
    }

    for part in [greet.upcast_ref::<gtk::Widget>(), sqlite.upcast_ref(), secrets.upcast_ref(), socket.upcast_ref(), messages.upcast_ref(), failure.upcast_ref(), buttons.upcast_ref()] {
        page.append(part);
    }
    let content = adw::ToolbarView::new();
    content.add_top_bar(&adw::HeaderBar::new());
    content.set_content(Some(&gtk::ScrolledWindow::builder().child(&adw::Clamp::builder().child(&page).build()).build()));
    let window = adw::ApplicationWindow::builder().application(app).title("Hello").default_width(560).default_height(760).content(&content).build();
    let core = core.clone();
    window.connect_destroy(move |_| showing.take().into_iter().for_each(|handler| core.disconnect(handler)));
    window.present();
}

/// Runs a call to the core on the main loop, showing its error under the page.
fn run(failure: &gtk::Label, work: impl Future<Output = Result<(), tscore::CoreError>> + 'static) {
    let failure = failure.clone();
    glib::spawn_future_local(async move {
        match work.await {
            Ok(()) => failure.set_text(""),
            Err(error) => failure.set_text(&format!("{error:?}")),
        }
    });
}

fn greet_now(core: &HelloCore, name: &adw::EntryRow, greeting: &adw::ActionRow, failure: &gtk::Label) {
    let (core, name, greeting) = (core.clone(), name.text(), greeting.clone());
    run(failure, async move {
        let answer = core.greet(&name).await?;
        greeting.set_title(&answer.text);
        greeting.set_subtitle(&format!("HTTP {}, {} ms", answer.status, answer.took_ms));
        Ok(())
    });
}

fn describe(launches: &Launches) -> String {
    let first = glib::DateTime::from_unix_local((launches.first / 1000.0) as i64).and_then(|date| date.format("%c")).map(String::from).unwrap_or_default();
    format!("{}, first {first}", launches.count)
}

fn show_token(core: &HelloCore, saved: &adw::ActionRow, failure: &gtk::Label) {
    let (core, saved) = (core.clone(), saved.clone());
    run(failure, async move {
        saved.set_subtitle(&core.token().await?.unwrap_or_else(|| "none".into()));
        Ok(())
    });
}

fn save_token(core: &HelloCore, token: &adw::EntryRow, saved: &adw::ActionRow, failure: &gtk::Label) {
    let (core, text, token, saved, shown) = (core.clone(), token.text(), token.clone(), saved.clone(), failure.clone());
    run(failure, async move {
        core.save_token(&text).await?;
        token.set_text("");
        show_token(&core, &saved, &shown);
        Ok(())
    });
}
