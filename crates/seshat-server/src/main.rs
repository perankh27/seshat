use std::net::SocketAddr;
use std::path::{Path, PathBuf};

use seshat_core::db::SeshatDb;
use seshat_server::store::ServerOpStore;
use seshat_server::workspaces::{load_workspace_definitions, workspace_data_dir};
use seshat_server::{build_multi_workspace_router, build_router, ServerState};
use tracing_subscriber::EnvFilter;

fn open_workspace_state(
    dir: &Path,
    sync_token: Option<String>,
    web_dir: Option<PathBuf>,
    ws_id: &str,
    ws_label: &str,
    multi_workspace: bool,
) -> ServerState {
    if let Err(e) = std::fs::create_dir_all(dir) {
        panic!("failed to create workspace directory {}: {e}", dir.display());
    }
    let sync_db_path = dir.join("seshat-sync.db");
    let view_db_path = dir.join("seshat-view.db");
    let weather_db_path = dir.join("seshat-weather.db");
    let settings_path = dir.join("server-settings.json");

    let store =
        ServerOpStore::open(&sync_db_path).expect("failed to open Seshat sync SQLite database");
    let view = SeshatDb::open(&view_db_path).expect("failed to open Seshat view SQLite database");

    let state = ServerState::new(store, view, sync_token, web_dir)
        .with_settings_path(settings_path)
        .with_weather_db_path(weather_db_path)
        .with_workspace_meta(ws_id, ws_label, multi_workspace);

    seshat_server::nextcloud_caldav::spawn_journal_tasks_sync_scheduler(state.clone());
    seshat_server::weather::spawn_weather_scheduler(state.clone());
    state
}

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();

    let data_dir = PathBuf::from(std::env::var("SESHAT_DATA_DIR").unwrap_or_else(|_| "/data".into()));
    let port: u16 = std::env::var("SESHAT_PORT")
        .or_else(|_| std::env::var("PORT"))
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(8080);
    let sync_token = std::env::var("SESHAT_SYNC_TOKEN").ok();
    let workspaces_env = std::env::var("SESHAT_WORKSPACES").ok();
    let web_dir = std::env::var("SESHAT_WEB_DIR")
        .ok()
        .map(PathBuf::from)
        .filter(|p| p.is_dir());

    let ws_defs = load_workspace_definitions(
        &data_dir,
        sync_token.as_deref(),
        workspaces_env.as_deref(),
    );

    let app = if ws_defs.len() > 1 {
        let mut entries = Vec::with_capacity(ws_defs.len());
        let ids: Vec<String> = ws_defs.iter().map(|d| d.id.clone()).collect();
        for def in ws_defs {
            let ws_dir = workspace_data_dir(&data_dir, &def.id);
            let st = open_workspace_state(
                &ws_dir,
                Some(def.token.clone()),
                web_dir.clone(),
                &def.id,
                &def.label,
                true,
            );
            entries.push((def, st));
        }
        tracing::info!(
            "Seshat Multi-Workspace-Modus aktiv ({} Workspaces: {})",
            entries.len(),
            ids.join(", ")
        );
        build_multi_workspace_router(entries)
    } else if let Some(single) = ws_defs.into_iter().next() {
        let ws_dir = workspace_data_dir(&data_dir, &single.id);
        let state = open_workspace_state(
            &ws_dir,
            Some(single.token),
            web_dir.clone(),
            &single.id,
            &single.label,
            false,
        );
        build_router(state)
    } else {
        let state = open_workspace_state(
            &data_dir,
            None,
            web_dir.clone(),
            "default",
            "Standard",
            false,
        );
        tracing::warn!(
            "SESHAT_SYNC_TOKEN ist leer/nicht gesetzt — alle /api/v1/* Endpunkte antworten fail-closed mit 503!"
        );
        build_router(state)
    };

    let addr = SocketAddr::from(([0, 0, 0, 0], port));
    tracing::info!(
        "Seshat Server startet auf http://{} (Daten: {}, Web-UI: {:?})",
        addr,
        data_dir.display(),
        web_dir
    );

    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("failed to bind TCP listener");
    axum::serve(listener, app)
        .await
        .expect("server exited with error");
}
