use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// Definition of a single isolated workspace hosted by `seshat-server`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceDefinition {
    /// Safe slug identifier (e.g. "default", "arbeit", "familie").
    pub id: String,
    /// Human-readable display label (e.g. "Privat", "Arbeit").
    pub label: String,
    /// Bearer token granting access to this workspace.
    pub token: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicWorkspaceInfo {
    pub id: String,
    pub label: String,
    pub multi_workspace: bool,
}

pub fn sanitize_workspace_id(raw: &str) -> Option<String> {
    let trimmed = raw.trim().to_lowercase();
    if trimmed.is_empty() || trimmed.len() > 48 {
        return None;
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
    {
        return None;
    }
    Some(trimmed)
}

/// Resolves the storage directory for a workspace inside `data_dir`.
/// The `"default"` workspace stays directly in `data_dir` for 100% backwards-compatibility;
/// additional named workspaces live under `<data_dir>/workspaces/<id>/`.
pub fn workspace_data_dir(base_data_dir: &Path, workspace_id: &str) -> PathBuf {
    if workspace_id == "default" {
        base_data_dir.to_path_buf()
    } else {
        base_data_dir.join("workspaces").join(workspace_id)
    }
}

/// Parses optional multi-workspace definitions from:
/// 1. `SESHAT_WORKSPACES` env var (`id:token,id2:token2` or `id=label:token`)
/// 2. `<data_dir>/workspaces.json` (`[{ "id": "...", "label": "...", "token": "..." }]`)
/// Combined with the primary `SESHAT_SYNC_TOKEN` as `"default"` workspace (if present).
pub fn load_workspace_definitions(
    base_data_dir: &Path,
    default_token: Option<&str>,
    env_spec: Option<&str>,
) -> Vec<WorkspaceDefinition> {
    let mut defs: Vec<WorkspaceDefinition> = Vec::new();

    if let Some(tok) = default_token.map(str::trim).filter(|s| !s.is_empty()) {
        defs.push(WorkspaceDefinition {
            id: "default".to_string(),
            label: "Standard".to_string(),
            token: tok.to_string(),
        });
    }

    // 1. File-based definitions (<data_dir>/workspaces.json)
    let file_path = base_data_dir.join("workspaces.json");
    if let Ok(raw) = std::fs::read_to_string(&file_path) {
        if let Ok(parsed) = serde_json::from_str::<Vec<WorkspaceDefinition>>(&raw) {
            for item in parsed {
                let Some(id) = sanitize_workspace_id(&item.id) else {
                    continue;
                };
                let token = item.token.trim().to_string();
                if token.is_empty() {
                    continue;
                }
                let label = if item.label.trim().is_empty() {
                    id.clone()
                } else {
                    item.label.trim().to_string()
                };
                if let Some(existing) = defs.iter_mut().find(|d| d.id == id) {
                    existing.label = label;
                    existing.token = token;
                } else {
                    defs.push(WorkspaceDefinition { id, label, token });
                }
            }
        }
    }

    // 2. Env-based definitions: SESHAT_WORKSPACES="arbeit:tok_a,familie:tok_b"
    if let Some(spec) = env_spec.map(str::trim).filter(|s| !s.is_empty()) {
        for part in spec.split([',', ';']) {
            let trimmed = part.trim();
            if trimmed.is_empty() {
                continue;
            }
            let Some((left, tok_raw)) = trimmed.split_once(':') else {
                continue;
            };
            let token = tok_raw.trim().to_string();
            if token.is_empty() {
                continue;
            }
            let (id_raw, label_raw) = match left.split_once('=') {
                Some((i, l)) => (i, l),
                None => (left, left),
            };
            let Some(id) = sanitize_workspace_id(id_raw) else {
                continue;
            };
            let label = {
                let l = label_raw.trim();
                if l.is_empty() { id.clone() } else { l.to_string() }
            };
            if let Some(existing) = defs.iter_mut().find(|d| d.id == id) {
                existing.label = label;
                existing.token = token;
            } else {
                defs.push(WorkspaceDefinition { id, label, token });
            }
        }
    }

    defs
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_env_and_default_workspace_definitions_safely() {
        let tmp = std::env::temp_dir().join(format!(
            "seshat-ws-test-{}",
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        std::fs::create_dir_all(&tmp).unwrap();
        let defs = load_workspace_definitions(
            &tmp,
            Some("tok-main"),
            Some("arbeit=Arbeit:tok-work, familie:tok-fam, ../evil:bad"),
        );
        assert_eq!(defs.len(), 3);
        assert_eq!(defs[0].id, "default");
        assert_eq!(defs[0].token, "tok-main");
        assert_eq!(defs[1].id, "arbeit");
        assert_eq!(defs[1].label, "Arbeit");
        assert_eq!(defs[1].token, "tok-work");
        assert_eq!(defs[2].id, "familie");
        assert_eq!(defs[2].token, "tok-fam");

        assert_eq!(workspace_data_dir(&tmp, "default"), tmp);
        assert_eq!(workspace_data_dir(&tmp, "arbeit"), tmp.join("workspaces").join("arbeit"));
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
