use std::sync::Arc;
use std::time::Duration;

use rustls::pki_types::ServerName;
use rustls::{ClientConfig, RootCertStore};
use serde::Serialize;
use seshat_core::db::SeshatDb;
use seshat_core::import_email::ImportEmailRequest;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use tokio_rustls::client::TlsStream;
use tokio_rustls::TlsConnector;

use crate::settings::{IntegrationTestResult, PublicImapSettings, StoredServerSettings};

#[derive(Debug, Clone)]
pub struct ImapConfig {
    pub host: String,
    pub port: u16,
    pub username: String,
    pub password: String,
    pub folder: String,
    pub processed_folder: String,
    pub mark_as_read: bool,
    pub max_per_sync: usize,
    pub source: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImapSyncResult {
    pub folder: String,
    pub scanned: usize,
    pub imported: usize,
    pub skipped_duplicates: usize,
    pub errors: Vec<String>,
    pub created_entity_ids: Vec<String>,
}

impl ImapConfig {
    pub fn resolve(stored: &StoredServerSettings) -> Self {
        let ui = &stored.imap;
        let env_host = std::env::var("SESHAT_IMAP_HOST").unwrap_or_default();
        let env_port = std::env::var("SESHAT_IMAP_PORT")
            .ok()
            .and_then(|s| s.trim().parse::<u16>().ok());
        let env_user = std::env::var("SESHAT_IMAP_USER").unwrap_or_default();
        let env_pass = std::env::var("SESHAT_IMAP_PASSWORD").unwrap_or_default();
        let env_folder = std::env::var("SESHAT_IMAP_FOLDER").unwrap_or_default();
        let env_proc = std::env::var("SESHAT_IMAP_PROCESSED_FOLDER").unwrap_or_default();

        let host = if !ui.host.trim().is_empty() {
            ui.host.trim().to_string()
        } else {
            env_host.trim().to_string()
        };
        let port = ui.port.or(env_port).unwrap_or(993);
        let username = if !ui.username.trim().is_empty() {
            ui.username.trim().to_string()
        } else {
            env_user.trim().to_string()
        };
        let password = if !ui.password.trim().is_empty() {
            ui.password.trim().to_string()
        } else {
            env_pass.trim().to_string()
        };
        let folder = if !ui.folder.trim().is_empty() {
            ui.folder.trim().to_string()
        } else if !env_folder.trim().is_empty() {
            env_folder.trim().to_string()
        } else {
            "Seshat".to_string()
        };
        let processed_folder = if !ui.processed_folder.trim().is_empty() {
            ui.processed_folder.trim().to_string()
        } else {
            env_proc.trim().to_string()
        };
        let mark_as_read = ui.mark_as_read.unwrap_or(true);
        let max_per_sync = ui.max_per_sync.unwrap_or(25).clamp(1, 200);
        let source = if !ui.host.trim().is_empty() || !ui.username.trim().is_empty() {
            "ui".to_string()
        } else if !host.is_empty() {
            "env".to_string()
        } else {
            "none".to_string()
        };

        Self {
            host,
            port,
            username,
            password,
            folder,
            processed_folder,
            mark_as_read,
            max_per_sync,
            source,
        }
    }

    pub fn is_configured(&self) -> bool {
        !self.host.is_empty() && !self.username.is_empty() && !self.password.is_empty()
    }
}

pub fn public_imap_settings(stored: &StoredServerSettings) -> PublicImapSettings {
    let cfg = ImapConfig::resolve(stored);
    PublicImapSettings {
        host: cfg.host.clone(),
        port: cfg.port,
        username: cfg.username.clone(),
        has_password: !cfg.password.is_empty(),
        folder: cfg.folder.clone(),
        processed_folder: cfg.processed_folder.clone(),
        mark_as_read: cfg.mark_as_read,
        max_per_sync: cfg.max_per_sync,
        configured: cfg.is_configured(),
        source: cfg.source,
    }
}

// ==================== Minimal Async IMAPS (TLS 993) Client ====================

struct ImapClient {
    reader: BufReader<TlsStream<TcpStream>>,
    tag_counter: u32,
}

fn quote_imap_string(s: &str) -> String {
    let escaped = s.replace('\\', "\\\\").replace('"', "\\\"");
    format!("\"{escaped}\"")
}

fn parse_literal_size(line: &str) -> Option<usize> {
    let trimmed = line.trim_end_matches(['\r', '\n']);
    if !trimmed.ends_with('}') {
        return None;
    }
    let open = trimmed.rfind('{')?;
    let inner = &trimmed[open + 1..trimmed.len() - 1];
    let digits = inner.trim_end_matches('+');
    digits.parse::<usize>().ok()
}

impl ImapClient {
    async fn connect(host: &str, port: u16) -> Result<Self, String> {
        let addr = format!("{host}:{port}");
        let tcp = tokio::time::timeout(Duration::from_secs(15), TcpStream::connect(&addr))
            .await
            .map_err(|_| format!("IMAP-Verbindung zu {addr} abgelaufen (Timeout)."))?
            .map_err(|e| format!("Konnte nicht mit {addr} verbinden: {e}"))?;

        let mut roots = RootCertStore::empty();
        roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
        let tls_cfg = ClientConfig::builder_with_provider(Arc::new(
            rustls::crypto::ring::default_provider(),
        ))
        .with_safe_default_protocol_versions()
        .map_err(|e| format!("TLS-Protokollfehler: {e}"))?
        .with_root_certificates(roots)
        .with_no_client_auth();

        let connector = TlsConnector::from(Arc::new(tls_cfg));
        let server_name = ServerName::try_from(host.to_string())
            .map_err(|_| format!("Ungültiger IMAP-Hostname: {host}"))?;
        let tls = tokio::time::timeout(Duration::from_secs(15), connector.connect(server_name, tcp))
            .await
            .map_err(|_| "IMAP TLS-Handshake Timeout.".to_string())?
            .map_err(|e| format!("IMAP TLS-Handshake fehlgeschlagen: {e}"))?;

        let mut client = Self {
            reader: BufReader::new(tls),
            tag_counter: 0,
        };
        let mut greeting = String::new();
        tokio::time::timeout(Duration::from_secs(10), client.reader.read_line(&mut greeting))
            .await
            .map_err(|_| "Keine IMAP-Begrüßung vom Server erhalten.".to_string())?
            .map_err(|e| format!("Lesefehler bei IMAP-Begrüßung: {e}"))?;
        if !greeting.to_uppercase().starts_with("* OK") {
            return Err(format!("Unerwartete IMAP-Antwort: {}", greeting.trim()));
        }
        Ok(client)
    }

    async fn command(&mut self, cmd: &str) -> Result<(Vec<String>, Vec<Vec<u8>>), String> {
        self.tag_counter += 1;
        let tag = format!("A{:04}", self.tag_counter);
        let wire = format!("{tag} {cmd}\r\n");
        self.reader
            .get_mut()
            .write_all(wire.as_bytes())
            .await
            .map_err(|e| format!("IMAP-Schreibfehler: {e}"))?;
        self.reader
            .get_mut()
            .flush()
            .await
            .map_err(|e| format!("IMAP-Flush-Fehler: {e}"))?;

        let mut lines: Vec<String> = Vec::new();
        let mut literals: Vec<Vec<u8>> = Vec::new();
        let tag_prefix = format!("{tag} ");

        loop {
            let mut line = String::new();
            let n = tokio::time::timeout(Duration::from_secs(30), self.reader.read_line(&mut line))
                .await
                .map_err(|_| "IMAP-Befehl abgelaufen (Timeout).".to_string())?
                .map_err(|e| format!("IMAP-Lesefehler: {e}"))?;
            if n == 0 {
                return Err("IMAP-Verbindung unerwartet beendet.".into());
            }

            if let Some(lit_len) = parse_literal_size(&line) {
                if lit_len > 30 * 1024 * 1024 {
                    return Err(format!("E-Mail zu groß ({lit_len} Bytes)."));
                }
                let mut buf = vec![0u8; lit_len];
                tokio::time::timeout(Duration::from_secs(45), self.reader.read_exact(&mut buf))
                    .await
                    .map_err(|_| "Timeout beim Laden der E-Mail.".to_string())?
                    .map_err(|e| format!("Lesefehler bei E-Mail-Body: {e}"))?;
                literals.push(buf);
                lines.push(line);
                continue;
            }

            if line.starts_with(&tag_prefix) {
                let rest = line[tag_prefix.len()..].trim();
                let upper = rest.to_uppercase();
                if upper.starts_with("OK") {
                    return Ok((lines, literals));
                }
                return Err(format!("IMAP-Fehler: {rest}"));
            }
            lines.push(line);
        }
    }

    async fn login(&mut self, user: &str, pass: &str) -> Result<(), String> {
        let cmd = format!("LOGIN {} {}", quote_imap_string(user), quote_imap_string(pass));
        self.command(&cmd).await.map(|_| ())
    }

    async fn select(&mut self, folder: &str) -> Result<usize, String> {
        let (lines, _) = self
            .command(&format!("SELECT {}", quote_imap_string(folder)))
            .await?;
        let mut exists = 0usize;
        for l in &lines {
            let parts: Vec<&str> = l.split_whitespace().collect();
            if parts.len() >= 3 && parts[0] == "*" && parts[2].eq_ignore_ascii_case("EXISTS") {
                if let Ok(n) = parts[1].parse::<usize>() {
                    exists = n;
                }
            }
        }
        Ok(exists)
    }

    async fn uid_search_all(&mut self) -> Result<Vec<u32>, String> {
        let (lines, _) = self.command("UID SEARCH ALL").await?;
        let mut uids = Vec::new();
        for l in lines {
            let trimmed = l.trim();
            if let Some(rest) = trimmed.strip_prefix("* SEARCH") {
                for tok in rest.split_whitespace() {
                    if let Ok(uid) = tok.parse::<u32>() {
                        uids.push(uid);
                    }
                }
            }
        }
        Ok(uids)
    }

    async fn uid_fetch_rfc822(&mut self, uid: u32) -> Result<Vec<u8>, String> {
        let (_, literals) = self
            .command(&format!("UID FETCH {uid} (BODY.PEEK[])"))
            .await?;
        literals
            .into_iter()
            .max_by_key(|b| b.len())
            .ok_or_else(|| format!("Kein E-Mail-Inhalt für UID {uid} erhalten."))
    }

    async fn uid_mark_seen(&mut self, uid: u32) -> Result<(), String> {
        self.command(&format!("UID STORE {uid} +FLAGS.SILENT (\\Seen)"))
            .await
            .map(|_| ())
    }

    async fn uid_move_or_copy(&mut self, uid: u32, target_folder: &str) -> Result<(), String> {
        let quoted = quote_imap_string(target_folder);
        if self.command(&format!("UID MOVE {uid} {quoted}")).await.is_ok() {
            return Ok(());
        }
        self.command(&format!("UID COPY {uid} {quoted}")).await?;
        self.command(&format!("UID STORE {uid} +FLAGS.SILENT (\\Deleted)"))
            .await?;
        let _ = self.command("EXPUNGE").await;
        Ok(())
    }

    async fn logout(mut self) {
        let _ = self.command("LOGOUT").await;
    }
}

pub async fn test_imap_connection(stored: &StoredServerSettings) -> IntegrationTestResult {
    let cfg = ImapConfig::resolve(stored);
    if !cfg.is_configured() {
        return IntegrationTestResult {
            ok: false,
            message: "IMAP ist nicht vollständig konfiguriert (Host, Benutzername und App-Passwort erforderlich).".into(),
        };
    }

    let mut client = match ImapClient::connect(&cfg.host, cfg.port).await {
        Ok(c) => c,
        Err(e) => return IntegrationTestResult { ok: false, message: e },
    };

    if let Err(e) = client.login(&cfg.username, &cfg.password).await {
        client.logout().await;
        return IntegrationTestResult {
            ok: false,
            message: format!("Anmeldung fehlgeschlagen: {e}"),
        };
    }

    let res = match client.select(&cfg.folder).await {
        Ok(count) => IntegrationTestResult {
            ok: true,
            message: format!(
                "Verbunden mit {}:{} · Ordner „{}“ gefunden ({count} E-Mails).",
                cfg.host, cfg.port, cfg.folder
            ),
        },
        Err(e) => IntegrationTestResult {
            ok: false,
            message: format!(
                "Login OK, aber Ordner „{}“ konnte nicht geöffnet werden ({e}). Lege den Ordner einfach in deinem Mailprogramm an.",
                cfg.folder
            ),
        },
    };
    client.logout().await;
    res
}

pub async fn sync_imap_folder(
    db: &std::sync::Mutex<SeshatDb>,
    stored: &StoredServerSettings,
    communication_type_id: Option<String>,
) -> Result<ImapSyncResult, String> {
    let cfg = ImapConfig::resolve(stored);
    if !cfg.is_configured() {
        return Err("IMAP ist nicht konfiguriert (Einstellungen → E-Mail (IMAP)).".into());
    }

    let mut client = ImapClient::connect(&cfg.host, cfg.port).await?;
    client.login(&cfg.username, &cfg.password).await?;
    client.select(&cfg.folder).await.map_err(|e| {
        format!(
            "IMAP-Ordner „{}“ nicht gefunden ({e}).",
            cfg.folder
        )
    })?;

    let mut uids = client.uid_search_all().await?;
    // Process most recent emails up to max_per_sync
    if uids.len() > cfg.max_per_sync {
        let start = uids.len() - cfg.max_per_sync;
        uids = uids[start..].to_vec();
    }

    let mut result = ImapSyncResult {
        folder: cfg.folder.clone(),
        scanned: uids.len(),
        imported: 0,
        skipped_duplicates: 0,
        errors: Vec::new(),
        created_entity_ids: Vec::new(),
    };

    for uid in uids {
        let raw_bytes = match client.uid_fetch_rfc822(uid).await {
            Ok(b) => b,
            Err(e) => {
                result.errors.push(format!("UID {uid}: {e}"));
                continue;
            }
        };

        let import_req = ImportEmailRequest {
            filename: format!("imap-uid-{uid}.eml"),
            data_base64: String::new(),
            contact_entity_id: None,
            communication_type_id: communication_type_id.clone(),
            direction: None,
            include_attachments: true,
            mark_sensitive: false,
        };

        let outcome = {
            let guard = db
                .lock()
                .map_err(|e| format!("DB-Lock-Fehler: {e}"))?;
            guard.import_email_raw_bytes(&raw_bytes, &import_req)
        };

        match outcome {
            Ok(res) => {
                if res.skipped_duplicate {
                    result.skipped_duplicates += 1;
                } else {
                    result.imported += 1;
                    result.created_entity_ids.push(res.entity_id);
                }
                if cfg.mark_as_read {
                    let _ = client.uid_mark_seen(uid).await;
                }
                if !cfg.processed_folder.trim().is_empty()
                    && !cfg.processed_folder.eq_ignore_ascii_case(&cfg.folder)
                {
                    if let Err(e) = client.uid_move_or_copy(uid, &cfg.processed_folder).await {
                        result.errors.push(format!(
                            "UID {uid} konnte nicht nach „{}“ verschoben werden: {e}",
                            cfg.processed_folder
                        ));
                    }
                }
            }
            Err(e) => {
                result.errors.push(format!("UID {uid}: {e}"));
            }
        }
    }

    client.logout().await;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_imap_literal_sizes() {
        assert_eq!(parse_literal_size("* 1 FETCH (BODY[] {4096}\r\n"), Some(4096));
        assert_eq!(parse_literal_size("* 1 FETCH (BODY[] {123+}\r\n"), Some(123));
        assert_eq!(parse_literal_size("A001 OK FETCH completed\r\n"), None);
    }

    #[test]
    fn quotes_imap_strings_safely() {
        assert_eq!(quote_imap_string("Seshat"), "\"Seshat\"");
        assert_eq!(quote_imap_string("a\"b\\c"), "\"a\\\"b\\\\c\"");
    }
}
