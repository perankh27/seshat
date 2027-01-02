use std::net::{IpAddr, Ipv4Addr, SocketAddr, UdpSocket};
use std::path::Path;
use std::process::Stdio;
use std::sync::OnceLock;
use std::time::Duration;

use axum::extract::ws::{Message, WebSocket};
use regex::Regex;
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::process::Command;

use crate::settings::StoredServerSettings;

#[derive(Debug, Clone)]
pub struct RemoteConfig {
    pub host: String,
    pub ssh_port: u16,
    pub username: String,
    pub mac_address: String,
    pub broadcast_ip: String,
    pub wol_port: u16,
    pub ssh_key_path: String,
    pub default_session: String,
    pub default_command: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TmuxSessionInfo {
    pub name: String,
    pub windows: usize,
    pub attached: bool,
    pub created_ts: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteStatusResponse {
    pub configured: bool,
    pub online: bool,
    pub host: String,
    pub ssh_port: u16,
    pub username: String,
    pub mac_address: String,
    pub broadcast_ip: String,
    pub wol_port: u16,
    pub has_mac: bool,
    pub ssh_key_path: String,
    pub has_ssh_key: bool,
    pub default_session: String,
    pub default_command: String,
    pub sessions: Vec<TmuxSessionInfo>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteWakeResponse {
    pub sent: bool,
    pub mac_address: String,
    pub broadcast_ip: String,
    pub wol_port: u16,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemotePaneResponse {
    pub session: String,
    pub text: String,
    pub lines: usize,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteEnsureSessionRequest {
    pub session: Option<String>,
    pub command: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteSendRequest {
    pub session: Option<String>,
    pub text: String,
    #[serde(default = "default_true")]
    pub press_enter: bool,
    pub wait_ms: Option<u64>,
    pub lines: Option<usize>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteSendResponse {
    pub session: String,
    pub sent: bool,
    pub pane_text: String,
}

fn default_true() -> bool {
    true
}

fn env_non_empty(names: &[&str]) -> Option<String> {
    for n in names {
        if let Ok(v) = std::env::var(n) {
            let trimmed = v.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

impl RemoteConfig {
    pub fn resolve(stored: &StoredServerSettings, data_dir: &Path) -> Self {
        let r = &stored.remote;
        let host = if !r.host.trim().is_empty() {
            r.host.trim().to_string()
        } else {
            env_non_empty(&["SESHAT_REMOTE_HOST"]).unwrap_or_default()
        };
        let ssh_port = r
            .ssh_port
            .filter(|p| *p > 0)
            .or_else(|| {
                env_non_empty(&["SESHAT_REMOTE_PORT"]).and_then(|s| s.parse::<u16>().ok())
            })
            .unwrap_or(22);
        let username = if !r.username.trim().is_empty() {
            r.username.trim().to_string()
        } else {
            env_non_empty(&["SESHAT_REMOTE_USER"]).unwrap_or_default()
        };
        let mac_address = if !r.mac_address.trim().is_empty() {
            r.mac_address.trim().to_string()
        } else {
            env_non_empty(&["SESHAT_REMOTE_MAC"]).unwrap_or_default()
        };
        let broadcast_ip = if !r.broadcast_ip.trim().is_empty() {
            r.broadcast_ip.trim().to_string()
        } else {
            env_non_empty(&["SESHAT_REMOTE_BROADCAST"])
                .unwrap_or_else(|| "255.255.255.255".to_string())
        };
        let wol_port = r
            .wol_port
            .filter(|p| *p > 0)
            .or_else(|| {
                env_non_empty(&["SESHAT_REMOTE_WOL_PORT"]).and_then(|s| s.parse::<u16>().ok())
            })
            .unwrap_or(9);
        let default_key = data_dir.join("ssh").join("id_ed25519");
        let ssh_key_path = if !r.ssh_key_path.trim().is_empty() {
            r.ssh_key_path.trim().to_string()
        } else if let Some(env_key) = env_non_empty(&["SESHAT_REMOTE_SSH_KEY"]) {
            env_key
        } else if default_key.is_file() {
            default_key.to_string_lossy().to_string()
        } else {
            String::new()
        };
        let default_session = if !r.default_session.trim().is_empty() {
            r.default_session.trim().to_string()
        } else {
            env_non_empty(&["SESHAT_REMOTE_SESSION"]).unwrap_or_else(|| "agy".to_string())
        };
        let default_command = if !r.default_command.trim().is_empty() {
            r.default_command.trim().to_string()
        } else {
            env_non_empty(&["SESHAT_REMOTE_COMMAND"]).unwrap_or_else(|| "agy".to_string())
        };

        Self {
            host,
            ssh_port,
            username,
            mac_address,
            broadcast_ip,
            wol_port,
            ssh_key_path,
            default_session,
            default_command,
        }
    }

    pub fn is_ssh_configured(&self) -> bool {
        !self.host.is_empty() && !self.username.is_empty()
    }

    pub fn ssh_target(&self) -> Result<String, String> {
        let host = validate_host(&self.host)?;
        let user = validate_username(&self.username)?;
        Ok(format!("{user}@{host}"))
    }

    pub fn effective_key_exists(&self) -> bool {
        !self.ssh_key_path.is_empty() && Path::new(&self.ssh_key_path).is_file()
    }
}

pub fn validate_session_name(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        return Err("Session-Name muss zwischen 1 und 64 Zeichen lang sein.".to_string());
    }
    if trimmed.starts_with('-')
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
    {
        return Err(
            "Session-Name darf nur Buchstaben, Ziffern, '_', '-' und '.' enthalten."
                .to_string(),
        );
    }
    Ok(trimmed.to_string())
}

pub fn validate_host(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 253 {
        return Err("Remote-Host ist nicht konfiguriert.".to_string());
    }
    if trimmed.starts_with('-')
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':'))
    {
        return Err("Ungültiger Remote-Host.".to_string());
    }
    Ok(trimmed.to_string())
}

pub fn validate_username(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        return Err("SSH-Benutzername ist nicht konfiguriert.".to_string());
    }
    if trimmed.starts_with('-')
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
    {
        return Err("Ungültiger SSH-Benutzername.".to_string());
    }
    Ok(trimmed.to_string())
}

pub fn escape_posix_single_quoted(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('\'');
    for ch in s.chars() {
        if ch == '\'' {
            out.push_str("'\\''");
        } else {
            out.push(ch);
        }
    }
    out.push('\'');
    out
}

pub fn parse_mac_address(raw: &str) -> Result<[u8; 6], String> {
    let hex: String = raw.chars().filter(|c| c.is_ascii_hexdigit()).collect();
    if hex.len() != 12 {
        return Err(
            "Ungültige MAC-Adresse (erwartet z. B. AA:BB:CC:DD:EE:FF).".to_string(),
        );
    }
    let mut mac = [0u8; 6];
    for (i, slot) in mac.iter_mut().enumerate() {
        let byte_str = &hex[i * 2..i * 2 + 2];
        *slot = u8::from_str_radix(byte_str, 16)
            .map_err(|_| "Ungültige MAC-Adresse.".to_string())?;
    }
    Ok(mac)
}

pub fn build_wol_packet(mac: [u8; 6]) -> [u8; 102] {
    let mut pkt = [0u8; 102];
    pkt[..6].fill(0xFF);
    for i in 0..16 {
        let start = 6 + i * 6;
        pkt[start..start + 6].copy_from_slice(&mac);
    }
    pkt
}

pub fn send_wol_packet(cfg: &RemoteConfig) -> Result<RemoteWakeResponse, String> {
    let mac = parse_mac_address(&cfg.mac_address)?;
    let ip: IpAddr = cfg
        .broadcast_ip
        .parse()
        .unwrap_or(IpAddr::V4(Ipv4Addr::BROADCAST));
    let target = SocketAddr::new(ip, cfg.wol_port);
    let pkt = build_wol_packet(mac);

    let bind_addr = match ip {
        IpAddr::V4(_) => SocketAddr::new(IpAddr::V4(Ipv4Addr::UNSPECIFIED), 0),
        IpAddr::V6(_) => SocketAddr::new(IpAddr::V6(std::net::Ipv6Addr::UNSPECIFIED), 0),
    };
    let sock = UdpSocket::bind(bind_addr)
        .map_err(|e| format!("WoL UDP-Socket konnte nicht geöffnet werden: {e}"))?;
    sock.set_broadcast(true)
        .map_err(|e| format!("WoL Broadcast fehlgeschlagen: {e}"))?;
    sock.send_to(&pkt, target)
        .map_err(|e| format!("WoL Magic Packet konnte nicht gesendet werden: {e}"))?;

    Ok(RemoteWakeResponse {
        sent: true,
        mac_address: cfg.mac_address.clone(),
        broadcast_ip: ip.to_string(),
        wol_port: cfg.wol_port,
    })
}

pub async fn check_ssh_reachable(cfg: &RemoteConfig) -> bool {
    let Ok(host) = validate_host(&cfg.host) else {
        return false;
    };
    let addr = format!("{host}:{}", cfg.ssh_port);
    matches!(
        tokio::time::timeout(Duration::from_millis(1500), TcpStream::connect(addr)).await,
        Ok(Ok(_))
    )
}

pub fn strip_ansi_codes(input: &str) -> String {
    static ANSI_RE: OnceLock<Regex> = OnceLock::new();
    let re = ANSI_RE.get_or_init(|| {
        Regex::new(r"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]")
            .expect("valid ansi regex")
    });
    let cleaned = re.replace_all(input, "");
    cleaned.replace('\r', "")
}

pub fn parse_tmux_sessions(stdout: &str) -> Vec<TmuxSessionInfo> {
    stdout
        .lines()
        .filter_map(|line| {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                return None;
            }
            let parts: Vec<&str> = trimmed.split('\t').collect();
            let name = parts.first()?.trim();
            if name.is_empty() {
                return None;
            }
            let windows = parts
                .get(1)
                .and_then(|s| s.trim().parse::<usize>().ok())
                .unwrap_or(1);
            let attached = parts
                .get(2)
                .and_then(|s| s.trim().parse::<usize>().ok())
                .unwrap_or(0)
                > 0;
            let created_ts = parts
                .get(3)
                .and_then(|s| s.trim().parse::<i64>().ok())
                .unwrap_or(0);
            Some(TmuxSessionInfo {
                name: name.to_string(),
                windows,
                attached,
                created_ts,
            })
        })
        .collect()
}

fn build_ssh_base_args(cfg: &RemoteConfig, force_tty: bool) -> Result<Vec<String>, String> {
    let target = cfg.ssh_target()?;
    let mut args = Vec::new();
    if force_tty {
        args.push("-tt".to_string());
    }
    args.push("-o".to_string());
    args.push("BatchMode=yes".to_string());
    args.push("-o".to_string());
    args.push("ConnectTimeout=6".to_string());
    args.push("-o".to_string());
    args.push("StrictHostKeyChecking=accept-new".to_string());
    args.push("-p".to_string());
    args.push(cfg.ssh_port.to_string());
    if !cfg.ssh_key_path.is_empty() {
        args.push("-i".to_string());
        args.push(cfg.ssh_key_path.clone());
    }
    args.push(target);
    Ok(args)
}

async fn run_ssh_command(cfg: &RemoteConfig, remote_cmd: &str) -> Result<(bool, String, String), String> {
    let mut args = build_ssh_base_args(cfg, false)?;
    args.push(remote_cmd.to_string());

    let output = tokio::time::timeout(
        Duration::from_secs(12),
        Command::new("ssh")
            .args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .output(),
    )
    .await
    .map_err(|_| "SSH-Zeitüberschreitung (12 s).".to_string())?
    .map_err(|e| format!("ssh konnte nicht ausgeführt werden: {e}"))?;

    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
    Ok((output.status.success(), stdout, stderr))
}

pub async fn list_tmux_sessions(cfg: &RemoteConfig) -> Result<Vec<TmuxSessionInfo>, String> {
    let cmd = "tmux list-sessions -F '#{session_name}\t#{session_windows}\t#{session_attached}\t#{session_created}'";
    let (ok, stdout, stderr) = run_ssh_command(cfg, cmd).await?;
    if !ok {
        let lower = stderr.to_lowercase();
        if lower.contains("no server running")
            || lower.contains("no sessions")
            || lower.contains("failed to connect to server")
        {
            return Ok(Vec::new());
        }
        return Err(stderr.trim().to_string());
    }
    Ok(parse_tmux_sessions(&stdout))
}

pub async fn ensure_tmux_session(
    cfg: &RemoteConfig,
    session_raw: &str,
    command_raw: Option<&str>,
) -> Result<String, String> {
    let session = validate_session_name(session_raw)?;
    let q_session = escape_posix_single_quoted(&session);
    let startup_cmd = command_raw
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| cfg.default_command.trim());

    let remote_cmd = if startup_cmd.is_empty() {
        format!("tmux has-session -t {q_session} 2>/dev/null || tmux new-session -d -s {q_session}")
    } else {
        let q_cmd = escape_posix_single_quoted(startup_cmd);
        format!(
            "tmux has-session -t {q_session} 2>/dev/null || tmux new-session -d -s {q_session} {q_cmd}"
        )
    };
    let (ok, _stdout, stderr) = run_ssh_command(cfg, &remote_cmd).await?;
    if !ok {
        return Err(format!(
            "tmux-Session '{session}' konnte nicht gestartet werden: {}",
            stderr.trim()
        ));
    }
    Ok(session)
}

pub async fn capture_tmux_pane(
    cfg: &RemoteConfig,
    session_raw: &str,
    lines: usize,
) -> Result<RemotePaneResponse, String> {
    let session = validate_session_name(session_raw)?;
    let lines = lines.clamp(20, 2000);
    let q_session = escape_posix_single_quoted(&session);
    let cmd = format!("tmux capture-pane -t {q_session} -p -J -S -{lines}");
    let (ok, stdout, stderr) = run_ssh_command(cfg, &cmd).await?;
    if !ok {
        return Err(format!(
            "Pane konnte nicht gelesen werden: {}",
            stderr.trim()
        ));
    }
    let clean = strip_ansi_codes(&stdout);
    let trimmed_end = clean.trim_end_matches('\n').to_string();
    Ok(RemotePaneResponse {
        session,
        text: trimmed_end,
        lines,
    })
}

pub async fn send_to_tmux_session(
    cfg: &RemoteConfig,
    req: &RemoteSendRequest,
) -> Result<RemoteSendResponse, String> {
    let session_name = req
        .session
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(&cfg.default_session);
    let session = validate_session_name(session_name)?;
    let q_session = escape_posix_single_quoted(&session);

    // Ensure session exists before sending keys
    ensure_tmux_session(cfg, &session, None).await?;

    let text = req.text.trim_end_matches('\r');
    if !text.is_empty() {
        let q_text = escape_posix_single_quoted(text);
        let cmd = if req.press_enter {
            format!("tmux send-keys -t {q_session} -l -- {q_text} && tmux send-keys -t {q_session} Enter")
        } else {
            format!("tmux send-keys -t {q_session} -l -- {q_text}")
        };
        let (ok, _stdout, stderr) = run_ssh_command(cfg, &cmd).await?;
        if !ok {
            return Err(format!(
                "Eingabe konnte nicht gesendet werden: {}",
                stderr.trim()
            ));
        }
    } else if req.press_enter {
        let cmd = format!("tmux send-keys -t {q_session} Enter");
        let (ok, _stdout, stderr) = run_ssh_command(cfg, &cmd).await?;
        if !ok {
            return Err(format!("Enter konnte nicht gesendet werden: {}", stderr.trim()));
        }
    }

    let wait_ms = req.wait_ms.unwrap_or(650).min(5000);
    if wait_ms > 0 {
        tokio::time::sleep(Duration::from_millis(wait_ms)).await;
    }

    let pane = capture_tmux_pane(cfg, &session, req.lines.unwrap_or(180)).await?;
    Ok(RemoteSendResponse {
        session,
        sent: true,
        pane_text: pane.text,
    })
}

pub async fn build_status(cfg: &RemoteConfig) -> RemoteStatusResponse {
    let configured = cfg.is_ssh_configured();
    let online = if configured {
        check_ssh_reachable(cfg).await
    } else {
        false
    };
    let mut sessions = Vec::new();
    let mut error = None;
    if configured && online {
        match list_tmux_sessions(cfg).await {
            Ok(list) => sessions = list,
            Err(e) => error = Some(e),
        }
    }

    RemoteStatusResponse {
        configured,
        online,
        host: cfg.host.clone(),
        ssh_port: cfg.ssh_port,
        username: cfg.username.clone(),
        mac_address: cfg.mac_address.clone(),
        broadcast_ip: cfg.broadcast_ip.clone(),
        wol_port: cfg.wol_port,
        has_mac: !cfg.mac_address.is_empty(),
        ssh_key_path: cfg.ssh_key_path.clone(),
        has_ssh_key: cfg.effective_key_exists(),
        default_session: cfg.default_session.clone(),
        default_command: cfg.default_command.clone(),
        sessions,
        error,
    }
}

/// Interactive WebSocket <-> SSH PTY bridge using `script -qefc` (util-linux).
/// Avoids external PTY crate dependencies while delivering real terminal I/O.
pub async fn handle_terminal_ws(mut socket: WebSocket, cfg: RemoteConfig, session_raw: String) {
    let session = match validate_session_name(&session_raw) {
        Ok(s) => s,
        Err(e) => {
            let _ = socket
                .send(Message::Text(format!("\r\n[Fehler: {e}]\r\n").into()))
                .await;
            let _ = socket.send(Message::Close(None)).await;
            return;
        }
    };

    if !cfg.is_ssh_configured() {
        let _ = socket
            .send(Message::Text(
                "\r\n[Fehler: Remote-SSH ist noch nicht konfiguriert.]\r\n".into(),
            ))
            .await;
        let _ = socket.send(Message::Close(None)).await;
        return;
    }

    let ssh_args = match build_ssh_base_args(&cfg, true) {
        Ok(a) => a,
        Err(e) => {
            let _ = socket
                .send(Message::Text(format!("\r\n[Fehler: {e}]\r\n").into()))
                .await;
            let _ = socket.send(Message::Close(None)).await;
            return;
        }
    };

    let q_session = escape_posix_single_quoted(&session);
    let q_cmd = if cfg.default_command.trim().is_empty() {
        String::new()
    } else {
        format!(" {}", escape_posix_single_quoted(cfg.default_command.trim()))
    };
    let remote_shell_cmd = format!(
        "tmux attach-session -t {q_session} || tmux new-session -s {q_session}{q_cmd}"
    );

    let mut full_ssh_cmdline = String::from("TERM=xterm-256color ssh");
    for arg in &ssh_args {
        full_ssh_cmdline.push(' ');
        full_ssh_cmdline.push_str(&escape_posix_single_quoted(arg));
    }
    full_ssh_cmdline.push(' ');
    full_ssh_cmdline.push_str(&escape_posix_single_quoted(&remote_shell_cmd));

    let mut child = match Command::new("script")
        .args(["-qefc", &full_ssh_cmdline, "/dev/null"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
    {
        Ok(c) => c,
        Err(e) => {
            let _ = socket
                .send(Message::Text(
                    format!("\r\n[Fehler: Terminal-Brücke konnte nicht gestartet werden: {e}]\r\n")
                        .into(),
                ))
                .await;
            let _ = socket.send(Message::Close(None)).await;
            return;
        }
    };

    let mut child_stdin = match child.stdin.take() {
        Some(s) => s,
        None => return,
    };
    let mut child_stdout = match child.stdout.take() {
        Some(s) => s,
        None => return,
    };
    let mut child_stderr = child.stderr.take();

    let (tx_out, mut rx_out) = tokio::sync::mpsc::channel::<Vec<u8>>(64);
    let tx_err = tx_out.clone();

    let stdout_task = tokio::spawn(async move {
        let mut buf = [0u8; 4096];
        loop {
            match child_stdout.read(&mut buf).await {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if tx_out.send(buf[..n].to_vec()).await.is_err() {
                        break;
                    }
                }
            }
        }
    });

    let stderr_task = tokio::spawn(async move {
        if let Some(mut stderr) = child_stderr.take() {
            let mut buf = [0u8; 2048];
            loop {
                match stderr.read(&mut buf).await {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        if tx_err.send(buf[..n].to_vec()).await.is_err() {
                            break;
                        }
                    }
                }
            }
        }
    });

    loop {
        tokio::select! {
            maybe_out = rx_out.recv() => {
                match maybe_out {
                    Some(bytes) => {
                        let text = String::from_utf8_lossy(&bytes).to_string();
                        if socket.send(Message::Text(text.into())).await.is_err() {
                            break;
                        }
                    }
                    None => break,
                }
            }
            maybe_ws = socket.recv() => {
                match maybe_ws {
                    Some(Ok(Message::Text(text))) => {
                        if child_stdin.write_all(text.as_bytes()).await.is_err() {
                            break;
                        }
                        let _ = child_stdin.flush().await;
                    }
                    Some(Ok(Message::Binary(bin))) => {
                        if child_stdin.write_all(&bin).await.is_err() {
                            break;
                        }
                        let _ = child_stdin.flush().await;
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Ok(_)) => {}
                    Some(Err(_)) => break,
                }
            }
        }
    }

    drop(child_stdin);
    let _ = child.kill().await;
    stdout_task.abort();
    stderr_task.abort();
    let _ = socket.send(Message::Close(None)).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_mac_formats() {
        let m1 = parse_mac_address("AA:BB:CC:DD:EE:FF").unwrap();
        let m2 = parse_mac_address("aa-bb-cc-dd-ee-ff").unwrap();
        let m3 = parse_mac_address("aabbccddeeff").unwrap();
        assert_eq!(m1, [0xAA, 0xBB, 0xCC, 0xDD, 0xEE, 0xFF]);
        assert_eq!(m1, m2);
        assert_eq!(m2, m3);
        assert!(parse_mac_address("12:34").is_err());
    }

    #[test]
    fn builds_valid_wol_packet() {
        let mac = [1, 2, 3, 4, 5, 6];
        let pkt = build_wol_packet(mac);
        assert_eq!(pkt.len(), 102);
        assert_eq!(&pkt[..6], &[0xFF; 6]);
        for i in 0..16 {
            assert_eq!(&pkt[6 + i * 6..6 + (i + 1) * 6], &mac);
        }
    }

    #[test]
    fn validates_session_names() {
        assert_eq!(validate_session_name("agy").unwrap(), "agy");
        assert_eq!(validate_session_name("agy-work_1.2").unwrap(), "agy-work_1.2");
        assert!(validate_session_name("").is_err());
        assert!(validate_session_name("-rf").is_err());
        assert!(validate_session_name("a; rm -rf /").is_err());
        assert!(validate_session_name("a b").is_err());
    }

    #[test]
    fn strips_ansi_escape_sequences() {
        let raw = "\x1b[1;32mHello\x1b[0m \x1b]0;title\x07World\r\n";
        assert_eq!(strip_ansi_codes(raw), "Hello World\n");
    }

    #[test]
    fn escapes_posix_single_quotes() {
        assert_eq!(escape_posix_single_quoted("hello"), "'hello'");
        assert_eq!(escape_posix_single_quoted("it's ok"), "'it'\\''s ok'");
    }

    #[test]
    fn parses_tmux_list_output() {
        let out = "agy\t2\t1\t1700000000\nbuild\t1\t0\t1700000100\n";
        let sessions = parse_tmux_sessions(out);
        assert_eq!(sessions.len(), 2);
        assert_eq!(sessions[0].name, "agy");
        assert_eq!(sessions[0].windows, 2);
        assert!(sessions[0].attached);
        assert_eq!(sessions[1].name, "build");
        assert!(!sessions[1].attached);
    }
}
