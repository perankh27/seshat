use serde::{Deserialize, Serialize};
use tauri::AppHandle;
#[cfg(not(mobile))]
use tauri::Emitter;

const GITHUB_LATEST_RELEASE_API: &str =
    "https://api.github.com/repos/perankh27/seshat/releases/latest";
const GITHUB_RELEASES_PAGE: &str = "https://github.com/perankh27/seshat/releases";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateInfo {
    pub current_version: String,
    pub latest_version: Option<String>,
    pub update_available: bool,
    /// "update_available" | "up_to_date" | "no_published_release"
    pub status: String,
    pub release_name: Option<String>,
    pub release_notes: Option<String>,
    pub published_at: Option<String>,
    pub release_url: String,
    pub download_url: Option<String>,
    pub download_filename: Option<String>,
    pub can_auto_install: bool,
    pub auto_install_note: Option<String>,
    pub platform: String,
}

#[cfg(not(mobile))]
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateProgressEvent {
    phase: String,
    downloaded: u64,
    total: Option<u64>,
}

#[derive(Debug, Deserialize)]
struct GithubRelease {
    tag_name: String,
    name: Option<String>,
    body: Option<String>,
    html_url: String,
    published_at: Option<String>,
    draft: bool,
    prerelease: bool,
    #[serde(default)]
    assets: Vec<GithubAsset>,
}

#[derive(Debug, Deserialize)]
struct GithubAsset {
    name: String,
    browser_download_url: String,
}

fn current_platform() -> &'static str {
    if cfg!(target_os = "android") {
        "android"
    } else if cfg!(target_os = "ios") {
        "ios"
    } else if cfg!(target_os = "windows") {
        "windows"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else {
        "linux"
    }
}

fn parse_stable_semver(raw: &str) -> Option<(u64, u64, u64)> {
    let trimmed = raw.trim().trim_start_matches(['v', 'V']);
    let without_build = trimmed.split('+').next().unwrap_or(trimmed);
    // Reject prerelease suffixes (e.g. 0.3.0-beta.1) so we strictly offer stable releases
    if without_build.contains('-') {
        return None;
    }
    let mut parts = without_build.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    let patch = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    Some((major, minor, patch))
}

fn parse_any_semver_core(raw: &str) -> Option<(u64, u64, u64, bool)> {
    let trimmed = raw.trim().trim_start_matches(['v', 'V']);
    let without_build = trimmed.split('+').next().unwrap_or(trimmed);
    let mut dash_split = without_build.splitn(2, '-');
    let core = dash_split.next()?;
    let is_prerelease = dash_split.next().is_some();
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    let patch = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    Some((major, minor, patch, is_prerelease))
}

/// Returns true iff `latest` is a valid stable release strictly newer than `current`.
pub fn is_newer_stable_version(current: &str, latest: &str) -> bool {
    let Some(lat) = parse_stable_semver(latest) else {
        return false;
    };
    let Some((cmaj, cmin, cpat, cpre)) = parse_any_semver_core(current) else {
        return false;
    };
    let cur = (cmaj, cmin, cpat);
    lat > cur || (lat == cur && cpre)
}

fn pick_platform_asset(assets: &[GithubAsset]) -> Option<(&str, &str)> {
    let find_ext = |needles: &[&str]| -> Option<(&str, &str)> {
        for needle in needles {
            if let Some(a) = assets.iter().find(|a| {
                let low = a.name.to_lowercase();
                low.ends_with(needle) && !low.ends_with(".sig")
            }) {
                return Some((a.name.as_str(), a.browser_download_url.as_str()));
            }
        }
        None
    };

    if cfg!(target_os = "android") {
        find_ext(&[".apk"])
    } else if cfg!(target_os = "windows") {
        find_ext(&["-setup.exe", ".exe", ".msi"])
    } else if cfg!(target_os = "macos") {
        find_ext(&[".dmg", ".app.tar.gz"])
    } else {
        // Linux: prefer AppImage (supports future in-app auto-updates), fallback to rpm/deb
        find_ext(&[".appimage", ".rpm", ".deb"])
    }
}

#[cfg(not(mobile))]
fn runtime_supports_inplace_update() -> (bool, Option<String>) {
    #[cfg(target_os = "linux")]
    {
        if std::env::var_os("APPIMAGE").is_some() {
            (true, None)
        } else {
            (
                false,
                Some(
                    "Direktes Auto-Update unter Linux funktioniert im AppImage. Für lokal installierte Binaries/Pakete bitte das neue Paket herunterladen."
                        .to_string(),
                ),
            )
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        (true, None)
    }
}

pub async fn check_app_update(app: &AppHandle) -> Result<AppUpdateInfo, String> {
    let current_version = app.package_info().version.to_string();
    let platform = current_platform().to_string();

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(12))
        .user_agent(format!("Seshat/{current_version}"))
        .build()
        .map_err(|e| format!("HTTP-Client-Fehler: {e}"))?;

    let resp = client
        .get(GITHUB_LATEST_RELEASE_API)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("GitHub-Releases nicht erreichbar: {e}"))?;

    if resp.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(AppUpdateInfo {
            current_version,
            latest_version: None,
            update_available: false,
            status: "no_published_release".to_string(),
            release_name: None,
            release_notes: None,
            published_at: None,
            release_url: GITHUB_RELEASES_PAGE.to_string(),
            download_url: None,
            download_filename: None,
            can_auto_install: false,
            auto_install_note: None,
            platform,
        });
    }

    if !resp.status().is_success() {
        return Err(format!(
            "GitHub API antwortete mit HTTP {}",
            resp.status().as_u16()
        ));
    }

    let release: GithubRelease = resp
        .json()
        .await
        .map_err(|e| format!("Ungültige GitHub-Release-Antwort: {e}"))?;

    if release.draft || release.prerelease {
        return Ok(AppUpdateInfo {
            current_version,
            latest_version: None,
            update_available: false,
            status: "no_published_release".to_string(),
            release_name: None,
            release_notes: None,
            published_at: None,
            release_url: GITHUB_RELEASES_PAGE.to_string(),
            download_url: None,
            download_filename: None,
            can_auto_install: false,
            auto_install_note: None,
            platform,
        });
    }

    let latest_clean = release
        .tag_name
        .trim()
        .trim_start_matches(['v', 'V'])
        .to_string();
    let update_available = is_newer_stable_version(&current_version, &latest_clean);
    let picked = pick_platform_asset(&release.assets);

    #[cfg_attr(mobile, allow(unused_mut))]
    let mut can_auto_install = false;
    #[cfg_attr(mobile, allow(unused_mut))]
    let mut auto_install_note: Option<String> = None;

    #[cfg(not(mobile))]
    if update_available {
        let (supported, reason) = runtime_supports_inplace_update();
        if !supported {
            auto_install_note = reason;
        } else {
            use tauri_plugin_updater::UpdaterExt;
            match app.updater() {
                Ok(updater) => match updater.check().await {
                    Ok(Some(_)) => {
                        can_auto_install = true;
                    }
                    Ok(None) => {
                        auto_install_note = Some(
                            "Für dieses Release ist kein signiertes Auto-Update-Manifest vorhanden — bitte über den Download-Button aktualisieren."
                                .to_string(),
                        );
                    }
                    Err(_) => {
                        auto_install_note = Some(
                            "Signiertes Auto-Update-Manifest (latest.json) ist für dieses Release nicht verfügbar — direkter Download steht bereit."
                                .to_string(),
                        );
                    }
                },
                Err(_) => {
                    can_auto_install = false;
                }
            }
        }
    }

    Ok(AppUpdateInfo {
        current_version,
        latest_version: Some(latest_clean),
        update_available,
        status: if update_available {
            "update_available".to_string()
        } else {
            "up_to_date".to_string()
        },
        release_name: release.name.filter(|s| !s.trim().is_empty()),
        release_notes: release.body.filter(|s| !s.trim().is_empty()),
        published_at: release.published_at,
        release_url: release.html_url,
        download_url: picked.map(|(_, url)| url.to_string()),
        download_filename: picked.map(|(name, _)| name.to_string()),
        can_auto_install,
        auto_install_note,
        platform,
    })
}

#[cfg(not(mobile))]
pub async fn install_app_update(app: &AppHandle) -> Result<(), String> {
    use tauri_plugin_updater::UpdaterExt;

    let (supported, reason) = runtime_supports_inplace_update();
    if !supported {
        return Err(reason.unwrap_or_else(|| {
            "Automatisches In-App-Update wird für diese Installationsart nicht unterstützt."
                .to_string()
        }));
    }

    let _ = app.emit(
        "seshat://update-progress",
        UpdateProgressEvent {
            phase: "checking".to_string(),
            downloaded: 0,
            total: None,
        },
    );

    let updater = app
        .updater()
        .map_err(|e| format!("Updater konnte nicht initialisiert werden: {e}"))?;

    let Some(update) = updater
        .check()
        .await
        .map_err(|e| format!("Update-Manifest konnte nicht geladen werden: {e}"))?
    else {
        return Err("Kein neueres signiertes Update verfügbar.".to_string());
    };

    let mut downloaded_total: u64 = 0;
    let app_for_chunk = app.clone();
    let app_for_finish = app.clone();

    update
        .download_and_install(
            move |chunk_len, content_length| {
                downloaded_total = downloaded_total.saturating_add(chunk_len as u64);
                let _ = app_for_chunk.emit(
                    "seshat://update-progress",
                    UpdateProgressEvent {
                        phase: "downloading".to_string(),
                        downloaded: downloaded_total,
                        total: content_length,
                    },
                );
            },
            move || {
                let _ = app_for_finish.emit(
                    "seshat://update-progress",
                    UpdateProgressEvent {
                        phase: "installing".to_string(),
                        downloaded: 0,
                        total: None,
                    },
                );
            },
        )
        .await
        .map_err(|e| format!("Update-Installation fehlgeschlagen: {e}"))?;

    let _ = app.emit(
        "seshat://update-progress",
        UpdateProgressEvent {
            phase: "restarting".to_string(),
            downloaded: 0,
            total: None,
        },
    );

    app.restart();
}

#[cfg(mobile)]
pub async fn install_app_update(_app: &AppHandle) -> Result<(), String> {
    Err(
        "Auf Mobilgeräten bitte die neue APK-Datei direkt über den Download-Button installieren."
            .to_string(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_stable_semver_versions_correctly() {
        assert!(is_newer_stable_version("0.2.0", "0.2.1"));
        assert!(is_newer_stable_version("0.2.0", "v0.3.0"));
        assert!(is_newer_stable_version("0.9.9", "1.0.0"));
        assert!(is_newer_stable_version("0.3.0-rc.1", "0.3.0"));
        assert!(!is_newer_stable_version("0.2.0", "0.2.0"));
        assert!(!is_newer_stable_version("0.2.1", "0.2.0"));
        // Reject prereleases as stable targets
        assert!(!is_newer_stable_version("0.2.0", "0.3.0-beta.1"));
    }
}
