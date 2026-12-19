#!/usr/bin/env bash
# Explicitly launched by the owner; never installs or updates system software.
set -eu
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
app=./linux-x86_64/rassvet-stream-studio
if [ "$(uname -m)" != x86_64 ]; then
  printf '%s\n' 'Готовая сборка только для Linux x86-64. Для другой архитектуры собери проект из исходников.' >&2
  exit 1
fi
if [ ! -f "$app" ]; then
  printf '%s\n' 'Готовый бинарник не найден. Команды сборки есть в README.md.' >&2
  exit 1
fi
if ! command -v ffmpeg >/dev/null; then
  printf '%s\n' 'FFmpeg не установлен: редактор откроется, но запись и Twitch не заработают.' >&2
fi
mount_opts=
if command -v findmnt >/dev/null; then
  mount_opts="$(findmnt -no OPTIONS -T "$app" 2>/dev/null || true)"
fi
if [ ! -x "$app" ] || [[ ",$mount_opts," == *,noexec,* ]]; then
  # Some removable drives are mounted noexec. Copy to a private per-user
  # temporary directory, without modifying permissions on the drive.
  work="$(mktemp -d "${XDG_RUNTIME_DIR:-/tmp}/rassvet-studio.XXXXXXXX")"
  trap 'rm -rf -- "$work"' EXIT
  install -m 700 -- "$app" "$work/studio"
  "$work/studio" "$@"
  exit $?
fi
exec "$app" "$@"
