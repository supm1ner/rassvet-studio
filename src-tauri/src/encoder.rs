use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::mpsc::{self, SyncSender, TrySendError};
use std::sync::{Mutex, MutexGuard};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const MAX_CHUNK: usize = 8 * 1024 * 1024;
const PUSH_WAIT: Duration = Duration::from_secs(2);
const STOP_WAIT: Duration = Duration::from_secs(12);
const TWITCH_RTMPS: &str = "rtmps://ingest.global-contribute.live-video.net:443/app";
const INSPECTOR_SUFFIX: &str = "?bandwidthtest=true";
const TWITCH_HOST: &str = "ingest.global-contribute.live-video.net";

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Mode {
    Record,
    Test,
    Inspector,
    Twitch,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Start {
    pub mode: Mode,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub mime_type: String,
    pub video_bitrate_kbps: Option<u32>,
    pub output_path: Option<String>,
    pub stream_key: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Status {
    phase: &'static str,
    mode: Option<Mode>,
    output_path: Option<String>,
    ffmpeg_available: bool,
    message: Option<&'static str>,
}

pub(crate) struct Studio {
    program: Option<PathBuf>,
    inner: Mutex<Session>,
}
struct Session {
    status: Status,
    active: Option<Active>,
    stopping: bool,
}
struct Active {
    child: Child,
    input: Option<SyncSender<Vec<u8>>>,
    writer: Option<JoinHandle<bool>>,
    output: Option<PathBuf>,
    #[cfg(windows)]
    key_task: Option<win_key::Task>,
}

impl Drop for Active {
    fn drop(&mut self) {
        self.input.take();
        if self.child.try_wait().ok().flatten().is_none() {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
        if let Some(writer) = self.writer.take() {
            let _ = writer.join();
        }
    }
}

#[cfg(not(windows))]
fn probe_ffmpeg() -> Option<PathBuf> {
    [
        "/usr/bin/ffmpeg",
        "/usr/local/bin/ffmpeg",
        "/opt/homebrew/bin/ffmpeg",
    ]
    .into_iter()
    .map(PathBuf::from)
    .find(|path| path.is_file())
}

#[cfg(windows)]
fn probe_ffmpeg() -> Option<PathBuf> {
    let own=std::env::current_exe().ok()?;
    let folder=own.parent()?;
    // Do not execute a PATH/CWD lookalike. The installer or owner places FFmpeg here.
    [folder.join("ffmpeg.exe"),folder.join("ffmpeg").join("bin").join("ffmpeg.exe")]
        .into_iter().find(|p| p.is_file())
}

#[cfg(windows)]
fn verified_windows_ffmpeg(cmd_path:&Path)->Result<(),String> {
    use std::os::windows::process::CommandExt;
    use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;
    let version=Command::new(cmd_path).args(["-hide_banner","-version"])
        .creation_flags(CREATE_NO_WINDOW).output()
        .map_err(|_|"Не удалось проверить FFmpeg. Проверь установленную сборку Windows.")?;
    // Fail closed on old/unknown OpenSSL-only builds that may not validate hostname.
    // GnuTLS and SChannel builds perform hostname as well as chain verification.
    let text=String::from_utf8_lossy(&version.stdout);
    let known=text.lines().any(|line|line.starts_with("configuration:")
        && line.split_ascii_whitespace().any(|flag|matches!(flag,"--enable-schannel"|"--enable-gnutls")));
    if !version.status.success()||!known {
        return Err("Для Twitch на Windows нужна сборка FFmpeg с GnuTLS или SChannel. Локальная запись доступна.".into());
    }
    Ok(())
}

fn demux(mime: &str) -> Option<&'static str> {
    if mime.len() > 200 {
        return None;
    }
    let ty = mime.split(';').next()?.trim().to_ascii_lowercase();
    match ty.as_str() {
        "video/webm" => Some("webm"),
        "video/mp4" => Some("mov"),
        _ => None,
    }
}

fn valid_key(key: &str) -> bool {
    (16..=192).contains(&key.len())
        && key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}

fn validate(request: &Start) -> Result<(&'static str, u32), String> {
    let source = demux(&request.mime_type)
        .ok_or("Браузер должен записывать видео в WebM или MP4.")?;
    if !(320..=1920).contains(&request.width)
        || !(180..=1080).contains(&request.height)
        || request.width % 2 != 0
        || request.height % 2 != 0
        || !(15..=60).contains(&request.fps)
    {
        return Err("Размер, частота или пропорции кадра вне допустимых пределов.".into());
    }
    let bitrate = request.video_bitrate_kbps.unwrap_or(4500);
    if !(400..=12000).contains(&bitrate) {
        return Err("Битрейт видео должен быть от 400 до 12000 кбит/с.".into());
    }
    if matches!(request.mode, Mode::Twitch | Mode::Inspector) {
        if bitrate > 8000 {
            return Err("Для Twitch выбери битрейт не выше 8000 кбит/с.".into());
        }
        if !request.stream_key.as_deref().is_some_and(valid_key) {
            return Err("Нужен корректный ключ трансляции Twitch, не ссылка.".into());
        }
    }
    Ok((source, bitrate))
}

fn safe_name(value: &str) -> bool {
    if value.len() > 140 || value.starts_with('.') || !value.to_ascii_lowercase().ends_with(".mp4") {
        return false;
    }
    #[cfg(windows)]
    {
        if value.trim()!=value || value.chars().any(|c| matches!(c,'<'|'>'|'"'|'|'|'?'|'*')) {return false;}
        let stem=value.split('.').next().unwrap_or("").trim_end().to_ascii_uppercase();
        if matches!(stem.as_str(),"CON"|"PRN"|"AUX"|"NUL"|"CONIN$"|"CONOUT$")
           || (stem.starts_with("COM")||stem.starts_with("LPT")) &&
               stem.get(3..).is_some_and(|n| matches!(n,"1"|"2"|"3"|"4"|"5"|"6"|"7"|"8"|"9"|"¹"|"²"|"³")) {
            return false;
        }
    }
    let mut parts = Path::new(value).components();
    matches!(parts.next(), Some(Component::Normal(_)))
        && parts.next().is_none()
        && !value.chars().any(|c| c.is_control() || matches!(c, '\\' | ':'))
}

fn open_recording(dir: &Path, filename: Option<&str>) -> Result<(File, PathBuf), String> {
    let name = match filename {
        Some(name) if safe_name(name) => name.to_owned(),
        Some(_) => return Err("Допустимо только имя файла .mp4 без папок.".into()),
        None => {
            let tick = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis();
            format!("Rassvet-{tick}.mp4")
        }
    };
    fs::create_dir_all(dir).map_err(|_| "Не удалось создать папку для записей.")?;
    let path = dir.join(name);
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let file = opts.open(&path).map_err(|e| {
        if e.kind() == io::ErrorKind::AlreadyExists {
            "Файл с таким именем уже существует; запись его не перезапишет."
        } else {
            "Не удалось создать файл записи в папке видео."
        }
    })?;
    Ok((file, path))
}

fn base_args(cmd: &mut Command, request: &Start, source: &str, bitrate: u32) {
    let fps = request.fps.to_string();
    let gop = (request.fps * 2).to_string();
    let rate = format!("{bitrate}k");
    let buffer = format!("{}k", bitrate * 2);
    let filter = format!(
        "scale={}:{}:force_original_aspect_ratio=decrease,pad={}:{}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p",
        request.width, request.height, request.width, request.height
    );
    cmd.args([
        "-hide_banner", "-loglevel", "quiet", "-nostdin",
        "-protocol_whitelist", "pipe", "-fflags", "+genpts",
        "-f", source, "-i", "pipe:0",
    ]);
    if request.mode == Mode::Inspector {
        // Private bandwidth probe always advertises AAC silence, never mixed user audio.
        cmd.args(["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo",
                  "-map", "0:v:0", "-map", "1:a:0", "-shortest"]);
    } else {
        cmd.args(["-map", "0:v:0", "-map", "0:a:0?"]);
    }
    cmd.args([
        "-sn", "-dn", "-map_metadata", "-1",
        "-vf", &filter, "-r", &fps, "-g", &gop, "-keyint_min", &gop, "-sc_threshold", "0",
        "-c:v", "libx264", "-preset", "veryfast", "-tune", "zerolatency", "-profile:v", "high",
        "-b:v", &rate, "-maxrate", &rate, "-bufsize", &buffer, "-threads", "4",
        "-c:a", "aac", "-b:a", "128k", "-ar", "48000",
    ]);
}

#[cfg(not(windows))]
type PreparedKey = File;
#[cfg(windows)]
type PreparedKey = win_key::Prepared;

#[cfg(target_os = "linux")]
fn private_stream_key(cmd: &mut Command, key: &str) -> Result<PreparedKey, String> {
    use std::os::fd::{AsRawFd, FromRawFd};
    use std::os::unix::process::CommandExt;
    const CHILD_FD: std::os::fd::RawFd = 197;
    // Linux anonymous RAM file: the key never appears in argv, the environment or a named file.
    let fd = unsafe {
        libc::memfd_create(
            b"rassvet-local-options\0".as_ptr().cast(),
            libc::MFD_CLOEXEC,
        )
    };
    if fd < 0 {
        return Err("Не удалось подготовить защищённый ввод ключа Twitch.".into());
    }
    // SAFETY: fd was created successfully above and ownership is transferred exactly once.
    let mut file = unsafe { File::from_raw_fd(fd) };
    write!(file, "rtmp_playpath={key}\n")
        .map_err(|_| "Не удалось подготовить ввод ключа Twitch.")?;
    let raw = file.as_raw_fd();
    // SAFETY: only async-signal-safe descriptor operations are performed after fork.
    unsafe {
        cmd.pre_exec(move || {
            let result = if raw == CHILD_FD {
                libc::fcntl(raw, libc::F_SETFD, 0)
            } else {
                libc::dup2(raw, CHILD_FD)
            };
            if result < 0 {
                Err(io::Error::last_os_error())
            } else {
                Ok(())
            }
        });
    }
    cmd.arg("-fpre").arg(format!("/proc/self/fd/{CHILD_FD}"));
    Ok(file)
}

#[cfg(windows)]
fn private_stream_key(cmd: &mut Command, key: &str) -> Result<PreparedKey, String> {
    win_key::prepare(cmd,key)
}

#[cfg(not(any(windows, target_os = "linux")))]
fn private_stream_key(_: &mut Command, _: &str) -> Result<PreparedKey, String> {
    Err("В этой сборке защищённый запуск Twitch доступен только в Linux и Windows.".into())
}
#[cfg(windows)]
mod win_key {
    use std::ffi::c_void;
    use std::mem::{size_of, zeroed};
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::ptr::{null, null_mut};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use std::{io, thread};
    use std::time::{Duration, Instant};
    use windows_sys::Win32::{
        Foundation::{GetLastError, LocalFree, ERROR_IO_PENDING, ERROR_PIPE_CONNECTED, HANDLE,
                    INVALID_HANDLE_VALUE, WAIT_OBJECT_0, WAIT_TIMEOUT},
        Security::{GetTokenInformation, TokenUser, SECURITY_ATTRIBUTES, TOKEN_QUERY, TOKEN_USER},
        Security::Authorization::{ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW},
        Storage::FileSystem::{FlushFileBuffers, WriteFile, FILE_FLAG_FIRST_PIPE_INSTANCE, FILE_FLAG_OVERLAPPED, PIPE_ACCESS_OUTBOUND},
        System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED},
        System::Pipes::{ConnectNamedPipe, CreateNamedPipeW, GetNamedPipeClientProcessId,
                         PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_MESSAGE, PIPE_WAIT},
        System::Threading::{CreateEventW, GetCurrentProcess, OpenProcessToken, WaitForSingleObject},
    };

    const ERROR_TEXT: &str = "Безопасный ввод ключа FFmpeg не сработал. Twitch не запущен.";
    const TRANSFER_TIMEOUT: Duration = Duration::from_secs(18);
    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(Some(0)).collect()
    }
    struct Local(*mut c_void);
    impl Drop for Local {
        fn drop(&mut self) {
            if !self.0.is_null() { unsafe { LocalFree(self.0); } }
        }
    }

    fn user_sid() -> io::Result<String> {
        unsafe {
            let mut raw = null_mut();
            if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut raw) == 0 {
                return Err(io::Error::last_os_error());
            }
            let token = OwnedHandle::from_raw_handle(raw);
            let mut size = 0u32;
            GetTokenInformation(token.as_raw_handle(), TokenUser, null_mut(), 0, &mut size);
            if size < size_of::<TOKEN_USER>() as u32 || size > 65536 {
                return Err(io::Error::last_os_error());
            }
            // TokenUser contains a pointer; Vec<u64> preserves the alignment it needs.
            let mut bytes=vec![0u64; (size as usize).div_ceil(8)];
            if GetTokenInformation(token.as_raw_handle(),TokenUser,bytes.as_mut_ptr().cast(),size,&mut size)==0 {
                return Err(io::Error::last_os_error());
            }
            let user=&*(bytes.as_ptr() as *const TOKEN_USER);
            let mut text=null_mut();
            if ConvertSidToStringSidW(user.User.Sid,&mut text)==0 || text.is_null() {
                return Err(io::Error::last_os_error());
            }
            let _guard=Local(text.cast());
            let length=(0..192).find(|i|*text.add(*i)==0).ok_or(io::ErrorKind::InvalidData)?;
            String::from_utf16(std::slice::from_raw_parts(text,length))
                .map_err(|_|io::ErrorKind::InvalidData.into())
        }
    }

    pub(super) struct Prepared {
        pipe: OwnedHandle,
        data: Vec<u8>,
    }
    impl Drop for Prepared {
        fn drop(&mut self) {
            // The one-shot preset is never written to disk, console or the process command line.
            self.data.fill(0);
        }
    }

    pub(super) fn prepare(cmd: &mut std::process::Command, key: &str) -> Result<Prepared,String> {
        let sid=user_sid().map_err(|_|ERROR_TEXT)?;
        if !sid.starts_with("S-") || !sid[2..].bytes().all(|b| b.is_ascii_digit()||b==b'-') {
            return Err(ERROR_TEXT.into());
        }
        let name=format!(r"\\.\pipe\rassvet-ffmpeg-{}",uuid::Uuid::new_v4());
        let acl=wide(&format!("D:P(A;;GA;;;{sid})"));
        let named=wide(&name);
        let mut descriptor=Local(null_mut());
        unsafe {
            if ConvertStringSecurityDescriptorToSecurityDescriptorW(acl.as_ptr(),1,&mut descriptor.0,null_mut())==0 {
                return Err(ERROR_TEXT.into());
            }
            let attributes=SECURITY_ATTRIBUTES {
                nLength:size_of::<SECURITY_ATTRIBUTES>() as u32,
                lpSecurityDescriptor:descriptor.0,
                bInheritHandle:0,
            };
            let raw=CreateNamedPipeW(
                named.as_ptr(),
                PIPE_ACCESS_OUTBOUND | FILE_FLAG_FIRST_PIPE_INSTANCE | FILE_FLAG_OVERLAPPED,
                PIPE_TYPE_MESSAGE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
                1,4096,4096,1000,&attributes,
            );
            if raw==INVALID_HANDLE_VALUE || raw.is_null(){return Err(ERROR_TEXT.into());}
            let pipe=OwnedHandle::from_raw_handle(raw);
            let data=format!("rtmp_playpath={key}\n").into_bytes();
            cmd.arg("-fpre").arg(name);
            Ok(Prepared{pipe,data})
        }
    }

    fn event() -> io::Result<OwnedHandle> {
        let raw=unsafe{CreateEventW(null(),1,0,null())};
        if raw.is_null(){Err(io::Error::last_os_error())}
        else {Ok(unsafe{OwnedHandle::from_raw_handle(raw)})}
    }

    // Drop the OVERLAPPED operation only after the OS has completed it, even on cancellation.
    fn finish(pipe: HANDLE, ov: &mut OVERLAPPED, deadline: Instant, cancelled: &AtomicBool)
        -> io::Result<u32>
    {
        unsafe {
            loop {
                let expired=Instant::now()>=deadline || cancelled.load(Ordering::Acquire);
                let result=if expired{WAIT_TIMEOUT}else{WaitForSingleObject(ov.hEvent,50)};
                if result==WAIT_OBJECT_0 {
                    let mut transferred=0;
                    return if GetOverlappedResult(pipe,ov,&mut transferred,0)!=0{Ok(transferred)}
                        else{Err(io::Error::last_os_error())};
                }
                if expired || result!=WAIT_TIMEOUT {
                    let _=CancelIoEx(pipe,ov);
                    let mut ignored=0;
                    let _=GetOverlappedResult(pipe,ov,&mut ignored,1);
                    return Err(io::ErrorKind::TimedOut.into());
                }
            }
        }
    }

    impl Prepared {
        fn transfer(&self,pid:u32,cancelled:&AtomicBool)->io::Result<()> {
            let deadline=Instant::now()+TRANSFER_TIMEOUT;
            let pipe=self.pipe.as_raw_handle();
            unsafe {
                let connect_event=event()?;
                let mut connect:OVERLAPPED=zeroed();
                connect.hEvent=connect_event.as_raw_handle();
                if ConnectNamedPipe(pipe,&mut connect)==0 {
                    match GetLastError() {
                        ERROR_PIPE_CONNECTED=>{},
                        ERROR_IO_PENDING=>{finish(pipe,&mut connect,deadline,cancelled)?;},
                        _=>return Err(io::Error::last_os_error()),
                    }
                }
                let mut actual_pid=0;
                if GetNamedPipeClientProcessId(pipe,&mut actual_pid)==0 || actual_pid!=pid
                    || cancelled.load(Ordering::Acquire) {
                    return Err(io::ErrorKind::PermissionDenied.into());
                }

                // PIPE_TYPE_MESSAGE + PIPE_WAIT: the whole short preset is a single
                // message. In particular a private-mode suffix is never a second write.
                let write_event=event()?;
                let mut op:OVERLAPPED=zeroed();
                op.hEvent=write_event.as_raw_handle();
                let mut count=0u32;
                let wanted=self.data.len() as u32;
                if WriteFile(pipe,self.data.as_ptr(),wanted,&mut count,&mut op)==0 {
                    if GetLastError()!=ERROR_IO_PENDING{return Err(io::Error::last_os_error());}
                    count=finish(pipe,&mut op,deadline,cancelled)?;
                }
                if count!=wanted {return Err(io::ErrorKind::WriteZero.into());}

                // The verified child reads this line, then waits for EOF. Flush
                // ensures consumption before closing; on shutdown the parent
                // kills the child first, which also unblocks a pending flush.
                if FlushFileBuffers(pipe)==0{return Err(io::Error::last_os_error());}
                Ok(())
            }
        }

        pub(super) fn deliver(self,pid:u32)->Result<Task,String> {
            let cancelled=Arc::new(AtomicBool::new(false));
            let handle_flag=cancelled.clone();
            let join=thread::Builder::new().name("rassvet-ffmpeg-local-key".into())
                .spawn(move || {
                    let ok=self.transfer(pid,&handle_flag).is_ok();
                    drop(self); // end of stream for the child's -fpre parser
                    ok
                })
                .map_err(|_|ERROR_TEXT)?;
            Ok(Task{cancelled,join:Some(join)})
        }
    }

    pub(super) struct Task {
        cancelled:Arc<AtomicBool>,
        join:Option<thread::JoinHandle<bool>>,
    }
    impl Task {
        pub(super) fn poll(&mut self)->Option<bool>{
            if self.join.as_ref().is_some_and(|t|t.is_finished()) {
                return Some(self.join.take().is_some_and(|t|t.join().unwrap_or(false)));
            }
            None
        }
    }
    impl Drop for Task {
        fn drop(&mut self) {
            self.cancelled.store(true,Ordering::Release);
            if let Some(t)=self.join.take(){let _=t.join();}
        }
    }
}


fn twitch_playpath(mode: Mode, key: &str) -> Result<String, String> {
    if !valid_key(key) {
        return Err("Нужен корректный ключ трансляции Twitch, не ссылка.".into());
    }
    match mode {
        Mode::Inspector => Ok(format!("{key}{INSPECTOR_SUFFIX}")),
        Mode::Twitch => Ok(key.to_owned()),
        _ => Err("Это не режим Twitch.".into()),
    }
}

fn configure_twitch_output(
    cmd: &mut Command,
    mode: Mode,
    key: &str,
    endpoint: &str,
    host: &str,
    cafile: Option<&Path>,
) -> Result<PreparedKey, String> {
    // Match Twitch URL semantics and OBS: the flag is part of the stream
    // name sent in the Publish command, not the Connect app/tcUrl.
    let link = Zeroizing::new(twitch_playpath(mode, key)?);
    let credential = private_stream_key(cmd, &link)?;
    cmd.args([
        "-f", "flv", "-flvflags", "no_duration_filesize", "-rw_timeout", "8000000",
        "-tls_verify", "1", "-verifyhost", host,
    ]);
    if let Some(file)=cafile {cmd.arg("-ca_file").arg(file);}
    cmd.args(["-rtmp_app", "app", endpoint]);
    Ok(credential)
}

fn ca_bundle() -> Option<&'static str> {
    [
        "/etc/ssl/certs/ca-certificates.crt",
        "/etc/ssl/cert.pem",
        "/etc/pki/tls/certs/ca-bundle.crt",
    ]
    .into_iter()
    .find(|name| Path::new(name).is_file())
}

impl Studio {
    pub(crate) fn twitch_output_running(&self) -> bool {
        let session = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        session.status.mode == Some(Mode::Twitch) && session.status.phase == "running"
    }

    pub(crate) fn require_idle(&self) -> Result<(), String> {
        let session = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        if session.active.is_some() || session.stopping {
            Err("Сначала останови текущую сессию.".into())
        } else { Ok(()) }
    }

    pub(crate) fn new() -> Self {
        Self::with_program(probe_ffmpeg())
    }

    fn with_program(program: Option<PathBuf>) -> Self {
        Self {
            inner: Mutex::new(Session {
                status: Status {
                    phase: "idle",
                    mode: None,
                    output_path: None,
                    ffmpeg_available: program.is_some(),
                    message: None,
                },
                active: None,
                stopping: false,
            }),
            program,
        }
    }

    fn guard(&self) -> MutexGuard<'_, Session> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn reap(session: &mut Session) {
        #[cfg(windows)]
        let pipe_failed=session.active.as_mut().and_then(|a|a.key_task.as_mut())
            .and_then(win_key::Task::poll)==Some(false);
        #[cfg(not(windows))]
        let pipe_failed=false;
        let exited = pipe_failed || session
            .active
            .as_mut()
            .is_some_and(|active| !matches!(active.child.try_wait(), Ok(None)));
        if exited {
            let _ = session.active.take();
            session.status.phase = "failed";
            session.status.message = Some(if pipe_failed {
                "Безопасный локальный ввод ключа не сработал. Twitch не запущен."
            } else {
                "Кодировщик завершился раньше времени. Проверь источник, FFmpeg и сеть, затем попробуй ещё раз."
            });
        }
    }

    pub(crate) fn status(&self) -> Status {
        let mut session = self.guard();
        Self::reap(&mut session);
        session.status.clone()
    }

    pub(crate) fn start(&self, mut request: Start, directory: &Path) -> Result<Status, String> {
        let (source, bitrate) = validate(&request)?;
        let program = self
            .program
            .as_ref()
            .ok_or("Установите FFmpeg и перезапустите «Лицей 34 Студия».")?;
        let mut session = self.guard();
        Self::reap(&mut session);
        if session.active.is_some() || session.stopping {
            return Err("Сначала останови текущую сессию.".into());
        }
        let mut cmd = Command::new(program);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
        }
        cmd.env_remove("FFREPORT")
            .env_remove("SSLKEYLOGFILE")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        base_args(&mut cmd, &request, source, bitrate);
        let mut local_path = None;
        let mut anonymous_key = None;
        match request.mode {
            Mode::Record => {
                let (file, path) = open_recording(directory, request.output_path.as_deref())?;
                local_path = Some(path);
                cmd.stdout(Stdio::from(file)).args([
                    "-f", "mp4", "-movflags", "frag_keyframe+empty_moov+default_base_moof",
                    "pipe:1",
                ]);
            }
            Mode::Test => {
                // Local encoder check only: no URL and no disk output.
                cmd.args(["-f", "null", "-"]);
            }
            Mode::Twitch | Mode::Inspector => {
                #[cfg(windows)]
                verified_windows_ffmpeg(program)?;
                #[cfg(windows)]
                let local_ca=program.parent().map(|p|p.join("cacert.pem")).filter(|p|p.is_file());
                #[cfg(windows)]
                let cafile=local_ca.as_deref(); // Otherwise FFmpeg's platform trust store.
                #[cfg(not(windows))]
                let cafile=Some(Path::new(ca_bundle().ok_or("Не найден системный пакет ca-certificates.")?));
                let key = Zeroizing::new(request.stream_key.take().ok_or("Нужен ключ Twitch.")?);
                anonymous_key = Some(configure_twitch_output(
                    &mut cmd, request.mode, &key, TWITCH_RTMPS, TWITCH_HOST, cafile,
                )?);
            }
        }
        let mut child = match cmd.spawn() {
            Ok(child) => child,
            Err(_) => {
                if let Some(path) = local_path {
                    let _ = fs::remove_file(path);
                }
                return Err("Не удалось запустить FFmpeg из системной папки.".into());
            }
        };
        #[cfg(windows)]
        let key_task=match anonymous_key.map(|key|key.deliver(child.id())).transpose() {
            Ok(task)=>task,
            Err(error)=>{
                let _=child.kill();
                let _=child.wait();
                return Err(error);
            }
        };
        #[cfg(not(windows))]
        drop(anonymous_key);
        let Some(mut pipe) = child.stdin.take() else {
            let _ = child.kill();
            let _ = child.wait();
            return Err("Не удалось открыть вход кодировщика.".into());
        };
        let (send, receive) = mpsc::sync_channel::<Vec<u8>>(3);
        let writer = match thread::Builder::new()
            .name("rassvet-ffmpeg-stdin".into())
            .spawn(move || {
                while let Ok(bytes) = receive.recv() {
                    if pipe.write_all(&bytes).is_err() {
                        return false;
                    }
                }
                true
            }) {
            Ok(writer) => writer,
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("Не удалось выделить поток записи.".into());
            }
        };
        session.status = Status {
            phase: "running",
            mode: Some(request.mode),
            output_path: local_path.as_ref().map(|p| p.to_string_lossy().into_owned()),
            ffmpeg_available: true,
            message: match request.mode {
                Mode::Twitch => Some("Кодировщик запущен. Эфир пока не подтверждён Twitch."),
                Mode::Inspector => Some("Кодировщик запущен для закрытой проверки. Статус Twitch ещё не подтверждён."),
                Mode::Test => Some("Локальная проверка кодировщика, без выхода в эфир."),
                Mode::Record => None,
            },
        };
        session.active = Some(Active {
            child,
            input: Some(send),
            writer: Some(writer),
            output: local_path,
            #[cfg(windows)]
            key_task,
        });
        Ok(session.status.clone())
    }

    pub(crate) fn decode_json_chunk(body: &serde_json::Value) -> Result<Vec<u8>, String> {
        // Wry's automatic postMessage fallback converts a top-level Uint8Array
        // into a bare array. Also accept the older explicit { bytes: [...] } form.
        let data = body
            .as_array()
            .or_else(|| body.get("bytes").and_then(serde_json::Value::as_array))
            .filter(|data| !data.is_empty() && data.len() <= 1024 * 1024)
            .ok_or("Передай бинарный кадр через Tauri ArrayBuffer.")?;
        data.iter()
            .map(|value| {
                value.as_u64().filter(|n| *n <= 255).map(|n| n as u8)
                    .ok_or("Неверные данные видеокадра.".to_owned())
            })
            .collect()
    }

    pub(crate) fn check_chunk(bytes: &[u8]) -> Result<(), String> {
        if bytes.is_empty() || bytes.len() > MAX_CHUNK {
            Err("Недопустимый размер кадра от браузера: ожидается 1 байт – 8 МиБ.".into())
        } else {
            Ok(())
        }
    }

    pub(crate) fn push(&self, mut bytes: Vec<u8>) -> Result<(), String> {
        Self::check_chunk(&bytes)?;
        let sender = {
            let mut session = self.guard();
            Self::reap(&mut session);
            session
                .active
                .as_ref()
                .and_then(|a| a.input.clone())
                .ok_or("Нет активного кодировщика.")?
        };
        let until = Instant::now() + PUSH_WAIT;
        loop {
            match sender.try_send(bytes) {
                Ok(()) => return Ok(()),
                Err(TrySendError::Disconnected(_)) => {
                    return Err("Кодировщик больше не принимает кадры.".into());
                }
                Err(TrySendError::Full(data)) if Instant::now() < until => {
                    bytes = data;
                    thread::sleep(Duration::from_millis(12));
                }
                Err(TrySendError::Full(_)) => {
                    return Err("Кодировщик не успевает. Останови сессию и снизь качество.".into());
                }
            }
        }
    }

    pub(crate) fn stop(&self) -> Status {
        self.stop_wait(STOP_WAIT)
    }

    fn stop_wait(&self, timeout: Duration) -> Status {
        let mut active = {
            let mut session = self.guard();
            let Some(active) = session.active.take() else {
                return session.status.clone();
            };
            session.stopping = true;
            session.status.phase = "stopping";
            session.status.message = None;
            active
        };
        active.input.take();
        let limit = Instant::now() + timeout;
        let exit = loop {
            match active.child.try_wait() {
                Ok(Some(status)) => break Some(status),
                Ok(None) if Instant::now() < limit => thread::sleep(Duration::from_millis(30)),
                _ => {
                    let _ = active.child.kill();
                    let _ = active.child.wait();
                    break None;
                }
            }
        };
        let writer_ok = active.writer.take().is_some_and(|w| w.join().unwrap_or(false));
        let valid_file = active.output.as_ref().is_none_or(|path| {
            path.metadata().ok().is_some_and(|meta| meta.len() >= 512)
        });
        let success = exit.as_ref().is_some_and(ExitStatus::success) && writer_ok && valid_file;
        drop(active);
        let mut session = self.guard();
        session.stopping = false;
        session.status.phase = if success { "idle" } else { "failed" };
        session.status.message = if !success {
            Some("Кодировщик не завершил работу штатно. Проверь источник или оставшийся файл.")
        } else {
            match session.status.mode {
                Some(Mode::Record) => Some("Запись сохранена."),
                Some(Mode::Test) => Some("Локальная проверка завершилась."),
                Some(Mode::Inspector) => Some("Кодировщик закрытой проверки остановлен."),
                _ => Some("Кодировщик остановлен."),
            }
        };
        session.status.clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    fn start(mode: Mode, mime: &str) -> Start {
        Start {
            mode, width: 320, height: 240, fps: 24,
            mime_type: mime.into(), video_bitrate_kbps: Some(700),
            output_path: None, stream_key: None,
        }
    }

    fn temp() -> PathBuf {
        let clock = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("rassvet-studio-test-{}-{clock}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        dir
    }

    fn fixture(program: &Path, mime: &str) -> Vec<u8> {
        let mut cmd = Command::new(program);
        cmd.args([
            "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=s=320x240:r=24:d=1.5",
            "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1.5",
        ]);
        if mime == "video/mp4" {
            cmd.args(["-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac",
                "-movflags", "frag_keyframe+empty_moov+default_base_moof", "-f", "mp4"]);
        } else {
            cmd.args(["-c:v", "libvpx", "-deadline", "realtime", "-c:a", "libopus", "-f", "webm"]);
        }
        let result=cmd.arg("pipe:1").output().expect("local fixture");
        assert!(result.status.success(), "{}", String::from_utf8_lossy(&result.stderr));
        result.stdout
    }

    #[test]
    fn validates_renderer_boundaries() {
        let key = "live_123456789_ABCD-987";
        assert_eq!(twitch_playpath(Mode::Twitch, key).unwrap(), key);
        assert_eq!(twitch_playpath(Mode::Inspector, key).unwrap(), format!("{key}?bandwidthtest=true"));
        assert!(twitch_playpath(Mode::Test, key).is_err());
        assert!(twitch_playpath(Mode::Inspector, &format!("{key}?bandwidthtest=false")).is_err());
        assert!(twitch_playpath(Mode::Twitch, &format!("{key}?bandwidthtest=true")).is_err());
        assert!(validate(&start(Mode::Inspector, "video/webm")).is_err());
        assert!(validate(&start(Mode::Record, "video/webm;codecs=vp8,opus")).is_ok());
        assert!(validate(&start(Mode::Record, "video/mp4;codecs=avc1")).is_ok());
        assert!(validate(&start(Mode::Record, "http://example.test/")).is_err());
        assert!(validate(&start(Mode::Twitch, "video/webm")).is_err());
        assert!(!valid_key("live_123456789?bandwidthtest=true"));
        assert!(!valid_key("live_123456789\nunsafe"));
        assert!(valid_key("live_123456789_ABCD-987"));
        assert!(safe_name("Запись-1.mp4"));
        assert!(!safe_name("../unsafe.mp4"));
        assert!(!safe_name("pipe:1.mp4"));
        assert!(Studio::check_chunk(&[]).is_err());
        assert!(Studio::check_chunk(&[0xAA]).is_ok());
    }

    #[test]
    fn accepts_raw_byte_fallback_without_losing_container_header() {
        let header = [26, 69, 223, 163];
        let unpack = Studio::decode_json_chunk;
        assert_eq!(unpack(&serde_json::json!(header)).unwrap(), header);
        assert_eq!(unpack(&serde_json::json!({ "bytes": header })).unwrap(), header);
        for invalid in [serde_json::json!([]), serde_json::json!([-1]),
                        serde_json::json!([256]), serde_json::json!([0.5]),
                        serde_json::json!(["26"]), serde_json::json!({})] {
            assert!(unpack(&invalid).is_err());
        }
    }

    #[test]
    fn actual_ffmpeg_pipeline_record_and_local_check() {
        let Some(program)=probe_ffmpeg() else { return };
        let dir=temp();
        let studio=Studio::with_program(Some(program.clone()));
        for (index,mime) in ["video/webm","video/mp4"].into_iter().enumerate() {
            let video=fixture(&program,mime);
            let mut request=start(Mode::Record,mime);
            request.output_path=Some(format!("record-{index}.mp4"));
            let running=studio.start(request,&dir).unwrap();
            assert_eq!(running.phase,"running");
            assert!(studio.start(start(Mode::Test,mime),&dir).is_err());
            for chunk in video.chunks(7*1024) { studio.push(chunk.to_vec()).unwrap(); }
            let stopped=studio.stop();
            assert_eq!(stopped.phase,"idle");
            let path=stopped.output_path.unwrap();
            let output=Command::new("/usr/bin/ffprobe").args([
                "-v","error","-show_entries","stream=codec_name","-of","csv=p=0",&path,
            ]).output().unwrap();
            let tracks=String::from_utf8(output.stdout).unwrap();
            assert!(tracks.contains("h264") && tracks.contains("aac"), "{tracks}");
            let mut collision=start(Mode::Record,mime);
            collision.output_path=Some(format!("record-{index}.mp4"));
            assert!(studio.start(collision,&dir).is_err());
            studio.start(start(Mode::Test,mime),&dir).unwrap();
            for chunk in video.chunks(7*1024) { studio.push(chunk.to_vec()).unwrap(); }
            assert_eq!(studio.stop().phase,"idle");
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(target_os = "linux")]
    #[test]
    #[ignore = "Explicit offline loopback probe; no Twitch network"]
    fn ffmpeg_private_playpath_loopback() {
        // The listener receives only a generated test signal. No user media or user key.
        let Some(program)=probe_ffmpeg() else { return };
        let reservation=TcpListener::bind("127.0.0.1:0").unwrap();
        let addr=reservation.local_addr().unwrap();
        drop(reservation);
        let fixture=fixture(&program,"video/webm");
        let dir=temp();
        let target=dir.join("loopback.mp4");
        let listen=format!("rtmp://{addr}/app/rassvet-demo");
        let endpoint=format!("rtmp://{addr}/app");
        let mut server=Command::new(&program).args([
            "-y","-hide_banner","-loglevel","error","-listen","1","-timeout","4",
            "-i",&listen,"-c","copy",
        ]).arg(&target).stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap();
        thread::sleep(Duration::from_millis(170));
        let request=start(Mode::Test,"video/webm");
        let mut client=Command::new(&program);
        client.stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null());
        base_args(&mut client,&request,"webm",700);
        let anonymous=private_stream_key(&mut client,"rassvet-demo").unwrap();
        assert!(!client.get_args().any(|a| a.to_string_lossy().contains("rassvet-demo")));
        client.args(["-f","flv","-flvflags","no_duration_filesize","-rtmp_app","app",&endpoint]);
        let mut process=client.spawn().unwrap();
        drop(anonymous);
        let bytes_result=process.stdin.take().unwrap().write_all(&fixture);
        let deadline=Instant::now()+Duration::from_secs(8);
        let client_result=wait_test(&mut process,deadline);
        let _=wait_test(&mut server,deadline);
        assert!(bytes_result.is_ok() && client_result.is_some_and(|s|s.success()));
        assert!(target.metadata().unwrap().len()>1024);
        let probe=Command::new("/usr/bin/ffprobe").args([
            "-v","error","-show_entries","stream=codec_name","-of","csv=p=0",
        ]).arg(&target).output().unwrap();
        let tracks=String::from_utf8(probe.stdout).unwrap();
        assert!(tracks.contains("h264") && tracks.contains("aac"),"{tracks}");
        fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(target_os = "linux")]
    #[test]
    #[ignore = "Explicit offline TLS + RTMP fixture; no Twitch network"]
    fn inspector_flag_reaches_real_tls_publish_without_public_retry() {
        let Some(program)=probe_ffmpeg() else { return };
        let script=Path::new(file!()).parent().unwrap().join("../tests/inspector-wire.py");
        let synthetic_key="live_123456789_ABCD-987";
        let expected=format!("{synthetic_key}?bandwidthtest=true");
        let source=fixture(&program,"video/webm");
        for expectation in ["accept", "deny"] {
            let dir=temp();
            let mut receiver=Command::new("python3").arg(&script).arg(&dir)
                .arg(&program).arg(&expected).arg(expectation)
                .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap();
            let until=Instant::now()+Duration::from_secs(8);
            let port=loop {
                if let Ok(value)=fs::read_to_string(dir.join("ready")) {
                    if let Ok(port)=value.parse::<u16>(){break port;}
                }
                assert!(Instant::now()<until,"loopback TLS fixture did not start");
                thread::sleep(Duration::from_millis(30));
            };
            let endpoint=format!("rtmps://127.0.0.1:{port}/app");
            let cert=dir.join("localhost.pem");
            let request=start(Mode::Inspector,"video/webm");
            let mut publisher=Command::new(&program);
            publisher.stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null());
            base_args(&mut publisher,&request,"webm",700);
            let key_fd=configure_twitch_output(
                &mut publisher,Mode::Inspector,synthetic_key,&endpoint,"localhost",Some(&cert),
            ).unwrap();
            assert!(!publisher.get_args().any(|a| {
                let v=a.to_string_lossy(); v.contains(synthetic_key)||v.contains(INSPECTOR_SUFFIX)
            }));
            let mut client=publisher.spawn().unwrap();
            drop(key_fd);
            let _=client.stdin.take().unwrap().write_all(&source);
            let deadline=Instant::now()+Duration::from_secs(12);
            let closed=wait_test(&mut client,deadline).expect("encoder drained or returned an error");
            let _=wait_test(&mut receiver,deadline);
            let incoming=fs::read(dir.join("wire.bin")).unwrap();
            let marker=b"\x02\x00\x07publish";
            let start_at=incoming.windows(marker.len()).position(|w|w==marker)
                .expect("observed real FFmpeg AMF0 Publish after TLS");
            let fields=&incoming[start_at+marker.len()..];
            assert_eq!(fields[..1],[0]);           // AMF0 transaction number.
            assert_eq!(fields[9..11],[5,2]);      // AMF0 null, string.
            let name_len=u16::from_be_bytes([fields[11],fields[12]]) as usize;
            assert_eq!(&fields[13..13+name_len],expected.as_bytes());
            assert!(incoming.windows(11).any(|w|w==b"\x00\x03app\x02\x00\x03app"));
            assert_eq!(incoming.windows(marker.len()).filter(|w|*w==marker).count(),1);
            if expectation=="accept" {
                assert!(closed.success(),"local Inspector stream should drain successfully");
                let path=dir.join("seen.mp4");
                let audio=Command::new(&program).args(["-hide_banner","-loglevel","error","-i"])
                    .arg(&path).args(["-map","0:a:0","-f","s16le","pipe:1"]).output().unwrap();
                assert!(audio.status.success() && !audio.stdout.is_empty());
                assert!(audio.stdout.iter().all(|sample|*sample==0),"input tone should not leak into probe");
                let probe=Command::new("/usr/bin/ffprobe").args([
                    "-v","error","-show_entries","stream=codec_name,sample_rate,channels","-of","csv=p=0",
                ]).arg(path).output().unwrap();
                let tracks=String::from_utf8(probe.stdout).unwrap();
                assert!(tracks.contains("h264") && tracks.contains("aac,48000,2"),"{tracks}");
            } else {
                assert!(!closed.success(),"rejected publish must fail, never silently go public");
            }
            fs::remove_dir_all(dir).unwrap();
        }
    }

    fn wait_test(child: &mut Child, deadline: Instant) -> Option<ExitStatus> {
        while Instant::now()<deadline {
            if let Some(exit)=child.try_wait().unwrap(){return Some(exit);}
            thread::sleep(Duration::from_millis(30));
        }
        let _=child.kill();
        let _=child.wait();
        None
    }
}
