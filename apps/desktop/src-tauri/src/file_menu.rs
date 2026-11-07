use crate::jobs::IpcError;
use serde::Serialize;
use tauri::{
    menu::{Menu, MenuItem, SubmenuBuilder},
    App, AppHandle, Emitter, Manager, State,
};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogResult};

pub struct FileMenu(Vec<MenuItem<tauri::Wry>>);

pub fn install(app: &App) -> tauri::Result<()> {
    let actions = [
        ("new_project", "&New project...", "CmdOrCtrl+N"),
        ("open_project", "&Open project...", "CmdOrCtrl+Shift+O"),
        ("open_file", "Open &file...", "CmdOrCtrl+O"),
        ("save_project", "&Save project", "CmdOrCtrl+S"),
        ("close_project", "&Close project", "CmdOrCtrl+Shift+W"),
        ("exit", "E&xit", "Alt+F4"),
    ];
    let items = actions
        .iter()
        .map(|(id, text, shortcut)| MenuItem::with_id(app, *id, *text, false, Some(*shortcut)))
        .collect::<tauri::Result<Vec<_>>>()?;
    let file = SubmenuBuilder::new(app, "&File")
        .items(&[&items[0], &items[1], &items[2]])
        .separator()
        .items(&[&items[3], &items[4]])
        .separator()
        .item(&items[5])
        .build()?;
    app.set_menu(Menu::with_items(app, &[&file])?)?;
    #[cfg(not(target_os = "macos"))]
    if let Some(window) = app.get_webview_window("main") {
        window.hide_menu()?;
    }
    app.manage(FileMenu(items));
    app.on_menu_event(|app, event| {
        let _ = app.emit("cassandra://file-menu", event.id().as_ref());
    });
    Ok(())
}

#[tauri::command]
pub fn configure_file_menu(
    has_project: bool,
    has_workspace: bool,
    busy: bool,
    menu: State<'_, FileMenu>,
) -> Result<(), IpcError> {
    for item in &menu.inner().0 {
        if item.id().as_ref() == "close_project" {
            item.set_text(if has_workspace && !has_project {
                "&Close file"
            } else {
                "&Close project"
            })
            .map_err(IpcError::operation)?;
        }
        let available = match item.id().as_ref() {
            "save_project" => has_project,
            "close_project" => has_workspace,
            _ => true,
        };
        item.set_enabled(available && !busy)
            .map_err(IpcError::operation)?;
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CloseDecision {
    Save,
    Discard,
    Cancel,
}

#[tauri::command]
pub async fn confirm_project_close(
    app: AppHandle,
    window: tauri::WebviewWindow,
) -> Result<CloseDecision, IpcError> {
    tauri::async_runtime::spawn_blocking(move || {
        let choice = app
            .dialog()
            .message("Save your project changes before closing?")
            .parent(&window)
            .title("Unsaved project changes")
            .buttons(MessageDialogButtons::YesNoCancelCustom(
                "Save and close".into(),
                "Discard changes".into(),
                "Cancel".into(),
            ))
            .blocking_show_with_result();
        match choice {
            MessageDialogResult::Yes => CloseDecision::Save,
            MessageDialogResult::No => CloseDecision::Discard,
            MessageDialogResult::Custom(label) if label == "Save and close" => CloseDecision::Save,
            MessageDialogResult::Custom(label) if label == "Discard changes" => {
                CloseDecision::Discard
            }
            _ => CloseDecision::Cancel,
        }
    })
    .await
    .map_err(IpcError::operation)
}

#[tauri::command]
pub fn exit_application(app: AppHandle) {
    app.exit(0);
}
