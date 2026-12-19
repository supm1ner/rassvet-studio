#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod encoder;
mod twitch_auth;
mod twitch_overlays;

use encoder::{Start, Status, Studio};
use twitch_auth::{TwitchAuth, View as TwitchView};
use twitch_overlays::{Hub as OverlayHub, OverlayView};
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
async fn studio_stop(studio: State<'_, Arc<Studio>>, overlays: State<'_, Arc<OverlayHub>>) -> Result<Status, String> {
    overlays.encoder_stop();
    let studio = Arc::clone(studio.inner());
    tauri::async_runtime::spawn_blocking(move || studio.stop())
        .await.map_err(|_| "Не удалось остановить сессию.".to_owned())
}

fn twitch_window(window: &WebviewWindow) -> Result<(), String> {
    if window.label() != "main" || !window.url().ok().as_ref().is_some_and(local_app) {
        return Err("Вход в Twitch доступен только в локальном окне Студии.".into());
    }
    Ok(())
}

#[tauri::command]
fn studio_twitch_state(window: WebviewWindow, auth: State<'_, Arc<TwitchAuth>>) -> Result<TwitchView, String> {
    twitch_window(&window)?;
    Ok(auth.view(Instant::now()))
}

#[tauri::command]
async fn studio_twitch_begin(window: WebviewWindow, auth: State<'_, Arc<TwitchAuth>>, extended: bool) -> Result<TwitchView, String> {
    twitch_window(&window)?;
    let auth = Arc::clone(auth.inner());
    tauri::async_runtime::spawn_blocking(move || auth.begin_with(extended, Instant::now())).await
        .map_err(|_| "Не удалось запросить код Twitch.".to_owned())?
}

#[tauri::command]
async fn studio_twitch_poll(window: WebviewWindow, auth: State<'_, Arc<TwitchAuth>>) -> Result<TwitchView, String> {
    twitch_window(&window)?;
    let auth = Arc::clone(auth.inner());
    tauri::async_runtime::spawn_blocking(move || auth.poll(Instant::now())).await
        .map_err(|_| "Не удалось проверить вход в Twitch.".to_owned())?
}

#[tauri::command]
async fn studio_twitch_open(window: WebviewWindow, auth: State<'_, Arc<TwitchAuth>>) -> Result<(), String> {
    twitch_window(&window)?;
    let auth = Arc::clone(auth.inner());
    tauri::async_runtime::spawn_blocking(move || auth.open_browser()).await
        .map_err(|_| "Откройте twitch.tv/activate в обычном браузере.".to_owned())?
}

#[tauri::command]
fn studio_twitch_cancel(
    window: WebviewWindow, auth: State<'_, Arc<TwitchAuth>>, overlays: State<'_, Arc<OverlayHub>>, disconnect: bool,
) -> Result<TwitchView, String> {
    twitch_window(&window)?;
    if disconnect { overlays.clear(); }
    Ok(auth.cancel(disconnect, Instant::now()))
}

#[tauri::command]
async fn studio_start_authenticated(
    window: WebviewWindow, request: Start, confirmed: bool, expected_login: String,
    auth: State<'_, Arc<TwitchAuth>>, studio: State<'_, Arc<Studio>>,
    overlays: State<'_, Arc<OverlayHub>>,
) -> Result<Status, String> {
    twitch_window(&window)?;
    if !confirmed || expected_login.len() > 25
        || !matches!(request.mode, encoder::Mode::Twitch | encoder::Mode::Inspector)
        || request.stream_key.is_some() || request.output_path.is_some()
    {
        return Err("Сначала подтвердите канал и режим отправки Twitch.".into());
    }
    if !cfg!(any(target_os = "linux", windows)) {
        return Err("Защищённый вывод Twitch доступен только в Linux и Windows.".into());
    }
    let studio = Arc::clone(studio.inner());
    let auth = Arc::clone(auth.inner());
    let overlays=Arc::clone(overlays.inner());
    tauri::async_runtime::spawn_blocking(move || {
        studio.require_idle()?;
        auth.with_key(&expected_login, Instant::now(), |mut key, generation| {
            let mut request = request;
            request.stream_key = Some(std::mem::take(&mut *key));
            let output=studio.start(request, &PathBuf::new())?;
            if studio.twitch_output_running() { overlays.encoder_start(generation); }
            Ok(output)
        })
    }).await.map_err(|_| "Не удалось подготовить вывод Twitch.".to_owned())?
}


#[tauri::command]
fn studio_twitch_overlay(
    window: WebviewWindow, auth: State<'_, Arc<TwitchAuth>>, studio: State<'_, Arc<Studio>>,
    overlays: State<'_, Arc<OverlayHub>>,
) -> Result<OverlayView, String> {
    twitch_window(&window)?;
    Ok(overlays.inner().read(Arc::clone(auth.inner()), studio.twitch_output_running()))
}

fn main() {
    let app = tauri::Builder::default()
        .manage(Arc::new(Studio::new()))
        .manage(CaptureArm::default())
        .manage(Arc::new(TwitchAuth::from_env()))
        .manage(OverlayHub::new())
        .invoke_handler(tauri::generate_handler![
            studio_arm_capture, studio_status, studio_start, studio_push, studio_stop,
            studio_twitch_state, studio_twitch_begin, studio_twitch_poll, studio_twitch_open,
            studio_twitch_cancel, studio_start_authenticated, studio_twitch_overlay
        ])
        .setup(|app| {
            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Лицей 34 Студия")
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
        .expect("Не удалось запустить «Лицей 34 Студия»");
    app.run(|handle, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            let _ = handle.state::<Arc<Studio>>().stop();
        }
    });
}
