#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod encoder;

use encoder::{Start, Status, Studio};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{
    ipc::{InvokeBody, Request}, webview::{NewWindowResponse, PermissionKind, PermissionResponse},
    Manager, State, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

#[derive(Default)]
struct CaptureArm(Mutex<[Option<Instant>; 3]>);

fn local_app(url: &Url) -> bool {
    match (url.scheme(), url.host_str(), url.port()) {
        ("tauri", Some("localhost"), None) => true,
        ("https" | "http", Some("tauri.localhost"), None) => true,
        ("http", Some("127.0.0.1"), Some(1420)) => cfg!(debug_assertions),
        _ => false,
    }
}

// Short-lived, one-use arm from an explicit source control. The OS may still show its chooser.
#[tauri::command]
fn studio_arm_capture(
    kind: String, window: WebviewWindow, armed: State<'_, CaptureArm>,
) -> Result<(), String> {
    if !window.url().ok().as_ref().is_some_and(local_app) {
        return Err("Источник можно включить только внутри студии.".into());
    }
    let index = match kind.as_str() {
        "screen" => 0, "camera" => 1, "microphone" => 2,
        _ => return Err("Неизвестный тип источника.".into()),
    };
    armed.0.lock().unwrap_or_else(|p| p.into_inner())[index] =
        Some(Instant::now() + Duration::from_secs(8));
    Ok(())
}

#[tauri::command]
fn studio_status(studio: State<'_, Arc<Studio>>) -> Status {
    studio.status()
}

fn directory(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let base = app.path().video_dir()
        .or_else(|_| app.path().home_dir().map(|home| home.join("Videos")))
        .map_err(|_| "Не найдена личная папка для записи.")?;
    Ok(base.join("Rassvet Studio"))
}

#[tauri::command]
async fn studio_start(
    request: Start, app: tauri::AppHandle, studio: State<'_, Arc<Studio>>,
) -> Result<Status, String> {
    let dir = if request.mode == encoder::Mode::Record { directory(&app)? } else { PathBuf::new() };
    let studio = Arc::clone(studio.inner());
    tauri::async_runtime::spawn_blocking(move || studio.start(request, &dir))
        .await.map_err(|_| "Не удалось начать сессию записи.".to_owned())?
}

#[tauri::command]
async fn studio_push(request: Request<'_>, studio: State<'_, Arc<Studio>>) -> Result<(), String> {
    let data = match request.body() {
        InvokeBody::Raw(data) => {
            Studio::check_chunk(data)?;
            data.to_vec()
        }
        InvokeBody::Json(body) => Studio::decode_json_chunk(body)?,
    };
    let studio = Arc::clone(studio.inner());
    tauri::async_runtime::spawn_blocking(move || studio.push(data))
        .await.map_err(|_| "Не удалось передать видеокадр.".to_owned())?
}

#[tauri::command]
async fn studio_stop(studio: State<'_, Arc<Studio>>) -> Result<Status, String> {
    let studio = Arc::clone(studio.inner());
    tauri::async_runtime::spawn_blocking(move || studio.stop())
        .await.map_err(|_| "Не удалось остановить сессию.".to_owned())
}

fn main() {
    let app = tauri::Builder::default()
        .manage(Arc::new(Studio::new()))
        .manage(CaptureArm::default())
        .invoke_handler(tauri::generate_handler![
            studio_arm_capture, studio_status, studio_start, studio_push, studio_stop
        ])
        .setup(|app| {
            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Rassvet Studio")
                .inner_size(1280.0, 800.0)
                .min_inner_size(720.0, 520.0)
                .on_navigation(local_app)
                .on_new_window(|_, _| NewWindowResponse::Deny)
                .on_permission_request(|webview, kind| {
                    let index = match kind {
                        PermissionKind::DisplayCapture => 0,
                        PermissionKind::Camera => 1,
                        PermissionKind::Microphone => 2,
                        _ => return PermissionResponse::Deny,
                    };
                    if !webview.url().ok().as_ref().is_some_and(local_app) {
                        return PermissionResponse::Deny;
                    }
                    let state = webview.state::<CaptureArm>();
                    let permitted = state.0.lock().unwrap_or_else(|p| p.into_inner())[index]
                        .take().is_some_and(|expiry| Instant::now() <= expiry);
                    if permitted { PermissionResponse::Allow } else { PermissionResponse::Deny }
                })
                .build()?;
            #[cfg(target_os = "linux")]
            window.with_webview(|wv| {
                use webkit2gtk::{SettingsExt, WebViewExt};
                if let Some(settings) = wv.inner().settings() {
                    settings.set_enable_media_stream(true);
                }
            })?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Не удалось запустить Rassvet Studio");
    app.run(|handle, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            let _ = handle.state::<Arc<Studio>>().stop();
        }
    });
}
