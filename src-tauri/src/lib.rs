mod commands;
mod sync_client;
mod updater;

use std::sync::{Arc, Mutex};

use commands::AppState;
use seshat_core::db::SeshatDb;
#[cfg(not(mobile))]
use seshat_core::seed::seed_demo_data;
use sync_client::SyncRuntimeState;
use tauri::Manager;
use tokio::sync::watch;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // On Linux/Wayland, GTK3 sets xdg_toplevel.app_id from g_get_prgname() rather than
    // GtkApplication's application_id. Setting prgname to our desktop file ID lets KWin/Wayland
    // resolve local.seshat.app.desktop and display the Seshat icon instead of the generic "W" icon.
    #[cfg(target_os = "linux")]
    {
        unsafe extern "C" {
            fn g_set_prgname(prgname: *const std::ffi::c_char);
        }
        unsafe {
            g_set_prgname(c"local.seshat.app".as_ptr());
        }
    }

    let builder = tauri::Builder::default();
    #[cfg(not(mobile))]
    let builder = builder
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build());

    builder
        .setup(|app| {
            #[cfg(not(mobile))]
            if let (Some(window), Some(icon)) =
                (app.get_webview_window("main"), app.default_window_icon())
            {
                let _ = window.set_icon(icon.clone());
            }

            let app_dir = app
                .path()
                .app_data_dir()
                .expect("failed to resolve app data directory");
            let db_path = app_dir.join("seshat.db");
            let db = SeshatDb::open(&db_path).expect("failed to open Seshat SQLite database");
            // Only auto-seed demo data on desktop; mobile starts clean so syncing with an existing
            // server pulls the real workspace without creating duplicate demo entities.
            #[cfg(not(mobile))]
            {
                seed_demo_data(&db).expect("failed to seed demo data");
                let _ = db.ensure_sensitive_data_predicate();
                let _ = db.ensure_builtin_computed_predicates();
            }

            let db_arc = Arc::new(Mutex::new(db));
            let runtime_arc = Arc::new(Mutex::new(SyncRuntimeState::default()));
            let (ws_restart_tx, ws_restart_rx) = watch::channel(0u64);

            sync_client::spawn_ws_listener(
                db_arc.clone(),
                runtime_arc.clone(),
                app.handle().clone(),
                ws_restart_rx,
            );

            app.manage(AppState {
                db: db_arc,
                sync_runtime: runtime_arc,
                ws_restart_tx,
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_workspace_overview,
            commands::get_entity_detail,
            commands::create_entity,
            commands::update_entity,
            commands::list_entity_revisions,
            commands::restore_entity_revision,
            commands::resolve_entity_conflict,
            commands::get_type_database_view,
            commands::set_entity_archived,
            commands::delete_entity,
            commands::list_trashed_entities,
            commands::restore_entity,
            commands::purge_entity,
            commands::empty_trash,
            commands::preview_workspace_zip,
            commands::import_workspace_zip,
            commands::toggle_entity_type,
            commands::create_predicate,
            commands::update_predicate,
            commands::record_fact,
            commands::update_fact,
            commands::update_fact_note,
            commands::retract_fact,
            commands::list_timeline,
            commands::list_timeline_filtered,
            commands::list_journal_notes,
            commands::search_workspace,
            commands::add_attachment,
            commands::get_attachment_data,
            commands::delete_attachment,
            commands::ocr_attachment,
            commands::transcribe_attachment,
            commands::export_workspace_json,
            commands::export_workspace_zip,
            commands::export_entity_markdown,
            commands::export_facts_csv,
            commands::preview_quick_capture,
            commands::commit_quick_capture,
            commands::get_sync_status,
            commands::save_sync_config,
            commands::test_sync_connection,
            commands::trigger_sync,
            commands::seed_demo_data,
            commands::preview_anytype_export,
            commands::import_anytype_export,
            commands::preview_obsidian_vault,
            commands::import_obsidian_vault,
            commands::preview_bank_import,
            commands::import_bank_file,
            commands::preview_whatsapp_import,
            commands::import_whatsapp_file,
            commands::preview_email_import,
            commands::import_email_file,
            commands::sync_imap_now,
            commands::list_day_related_entities,
            commands::open_external_url,
            commands::get_nextcloud_birthday_status,
            commands::sync_nextcloud_birthday,
            commands::delete_nextcloud_birthday,
            commands::sync_journal_nextcloud_tasks,
            commands::get_nextcloud_tasks,
            commands::toggle_nextcloud_task,
            commands::batch_toggle_nextcloud_tasks,
            commands::reschedule_nextcloud_tasks,
            commands::get_assistant_status,
            commands::chat_with_assistant,
            commands::get_server_settings,
            commands::update_server_settings,
            commands::test_server_integration,
            commands::list_ai_models,
            commands::check_app_update,
            commands::install_app_update,
            commands::get_immich_day_photos,
            commands::get_immich_asset_data,
            commands::get_weather_day,
            commands::get_weather_accuracy,
            commands::geocode_weather_location,
            commands::sync_weather_now,
            commands::write_weather_day_facts,
            commands::list_carddav_contacts,
            commands::get_entity_carddav_status,
            commands::sync_entity_carddav_contact,
            commands::unlink_entity_carddav_contact,
            commands::bulk_sync_carddav_contacts,
            commands::clip_web_page,
            commands::translate_text,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Seshat");
}
