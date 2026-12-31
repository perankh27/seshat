use std::net::SocketAddr;
use std::path::PathBuf;

use seshat_core::db::SeshatDb;
use seshat_server::store::ServerOpStore;
use seshat_server::{build_router, ServerState};
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();

    let data_dir = std::env::var("SESHAT_DATA_DIR").unwrap_or_else(|_| "/data".into());
    let port: u16 = std::env::var("SESHAT_PORT")
        .or_else(|_| std::env::var("PORT"))
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(8080);
    let sync_token = std::env::var("SESHAT_SYNC_TOKEN").ok();
    let web_dir = std::env::var("SESHAT_WEB_DIR")
        .ok()
        .map(PathBuf::from)
        .filter(|p| p.is_dir());

    let sync_db_path = PathBuf::from(&data_dir).join("seshat-sync.db");
    let view_db_path = PathBuf::from(&data_dir).join("seshat-view.db");
    let weather_db_path = PathBuf::from(&data_dir).join("seshat-weather.db");
    let settings_path = PathBuf::from(&data_dir).join("server-settings.json");

    let store =
        ServerOpStore::open(&sync_db_path).expect("failed to open Seshat sync SQLite database");
    let view = SeshatDb::open(&view_db_path).expect("failed to open Seshat view SQLite database");

    let state = ServerState::new(store, view, sync_token, web_dir.clone())
        .with_settings_path(settings_path)
        .with_weather_db_path(weather_db_path);
    if state.sync_token.is_none() {
        tracing::warn!(
            "SESHAT_SYNC_TOKEN ist leer/nicht gesetzt — alle /api/v1/* Endpunkte antworten fail-closed mit 503!"
        );
    }

    seshat_server::nextcloud_caldav::spawn_journal_tasks_sync_scheduler(state.clone());
    seshat_server::weather::spawn_weather_scheduler(state.clone());

    let app = build_router(state);
    let addr = SocketAddr::from(([0, 0, 0, 0], port));
    tracing::info!(
        "Seshat Server startet auf http://{} (Sync-DB: {}, Web-UI: {:?})",
        addr,
        sync_db_path.display(),
        web_dir
    );

    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("failed to bind TCP listener");
    axum::serve(listener, app)
        .await
        .expect("server exited with error");
}
