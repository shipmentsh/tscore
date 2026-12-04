use std::cell::{Cell, OnceCell};
use std::rc::Rc;

use adw::prelude::*;
use gtk::glib;

mod hello_core {
    include!(concat!(env!("OUT_DIR"), "/hello_core.rs"));
}

use hello_core::HelloCore;

fn main() -> glib::ExitCode {
    let app = adw::Application::builder().application_id("dev.tscore.Hello").build();
    let core = Rc::new(OnceCell::new());
    app.connect_activate(move |app| open_window(app, core.get_or_init(HelloCore::new)));
    app.run()
}

fn open_window(app: &adw::Application, core: &HelloCore) {
    let title = adw::EntryRow::builder().title("New note").show_apply_button(true).build();
    let notes = gtk::ListBox::builder().css_classes(["boxed-list"]).selection_mode(gtk::SelectionMode::None).build();
    notes.append(&title);
    {
        let core = core.clone();
        title.connect_apply(move |title| {
            let (core, title) = (core.clone(), title.clone());
            glib::spawn_future_local(async move {
                if core.add_note(&title.text()).await.is_ok() {
                    title.set_text("");
                }
            });
        });
    }
    let show_notes = {
        let (notes, title) = (notes.clone(), title.clone());
        move |core: &HelloCore| {
            notes.remove_all();
            notes.append(&title);
            for note in &core.notes() {
                notes.append(&adw::ActionRow::builder().title(&note.title).build());
            }
        }
    };
    show_notes(core);
    let showing = Cell::new(Some(core.connect_notes_notify(show_notes)));

    let content = adw::ToolbarView::new();
    content.add_top_bar(&adw::HeaderBar::new());
    content.set_content(Some(&gtk::ScrolledWindow::builder().child(&adw::Clamp::builder().child(&notes).margin_top(24).margin_bottom(24).build()).build()));
    let window = adw::ApplicationWindow::builder().application(app).title("Notes").default_width(560).default_height(760).content(&content).build();
    follow_active(app, &window, core);
    let core = core.clone();
    window.connect_destroy(move |_| showing.take().into_iter().for_each(|handler| core.disconnect(handler)));
    window.present();
}

/// Tells the core the app is in front while one of its windows shows, not minimized or on another workspace.
fn follow_active(app: &adw::Application, window: &adw::ApplicationWindow, core: &HelloCore) {
    let (app, core) = (app.clone(), core.clone());
    let tell = move |_: &adw::ApplicationWindow| core.set_active(app.windows().iter().any(|window| window.is_visible() && !window.is_suspended()));
    window.connect_suspended_notify(tell.clone());
    window.connect_visible_notify(tell);
}
