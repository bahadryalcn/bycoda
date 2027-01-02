set -eu
umask 077
BASE="$HOME/.bycoda-host"
ENTRY="$BASE/bin/bycoda-host"
VERSION=@@VERSION@@
RELEASE=@@RELEASE@@
EXISTED=0
[ -x "$ENTRY" ] && EXISTED=1
FORCE_UPGRADE=${BYCODA_HOST_FORCE_UPGRADE:-0}
HOST_PORT=${BYCODA_HOST_PORT:-3776}
# A package shipped inside the desktop installer, verified like a download.
ARCHIVE=${BYCODA_HOST_ARCHIVE:-}
NO_SERVICE=${BYCODA_HOST_NO_SERVICE:-0}
STAGE_ONLY=${BYCODA_HOST_STAGE_ONLY:-0}
TMP=
OLD_RUNTIME=$(cat "$BASE/runtime-path" 2>/dev/null || true)
DEST=
CANDIDATE=
NEED_PUBLISH=0
POINTER_PUBLISHED=0
LAUNCHER_PUBLISHED=0
COMMITTED=0
PREVIOUS_LAUNCHER=
PRIOR_SERVICE_REMOVED=0
SAME_RUNTIME_REGISTERED=0
UNINSTALL_FAILED=0
# Set while a previously registered service may need recovery on failure.
ROLLBACK=0
SSH_LOCK=

run_bounded() {
  LIMIT=$1
  shift
  if command -v timeout >/dev/null 2>&1; then
    if timeout -k 2 1 true >/dev/null 2>&1; then
      timeout -k 2 "$LIMIT" "$@"
    else
      timeout "$LIMIT" "$@"
    fi
    return $?
  fi
  "$@" &
  CMD_PID=$!
  (sleep "$LIMIT" && kill -TERM "$CMD_PID" 2>/dev/null && sleep 2 && kill -KILL "$CMD_PID" 2>/dev/null) &
  WATCH_PID=$!
  if wait "$CMD_PID"; then
    CMD_STATUS=0
  else
    CMD_STATUS=$?
  fi
  kill "$WATCH_PID" 2>/dev/null || true
  wait "$WATCH_PID" 2>/dev/null || true
  return "$CMD_STATUS"
}

# Returns 0 when a Host process may still be serving or holding the data
# directory, so recovery must not start a second Host.
host_may_be_running() {
  PROBE_BIN=$1
  if [ -n "$PROBE_BIN" ] && [ -x "$PROBE_BIN" ]; then
    if run_bounded 5 "$PROBE_BIN" connection-info >/dev/null 2>&1; then
      return 0
    fi
  fi
  if [ -f "$BASE/running.json" ]; then
    OLD_PID=$(sed -n 's/.*"pid"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p' "$BASE/running.json" 2>/dev/null | head -n 1 || true)
    case "$OLD_PID" in
      ''|0|*[!0-9]*) return 0 ;;
    esac
    if kill -0 "$OLD_PID" 2>/dev/null; then
      return 0
    fi
  fi
  return 1
}

publish_runtime() {
  mkdir -p "$BASE/bin"
  if [ -f "$ENTRY" ] && [ -n "$TMP" ]; then
    cp "$ENTRY" "$TMP/previous-launcher" 2>/dev/null && PREVIOUS_LAUNCHER="$TMP/previous-launcher" || true
  fi
  if [ -n "$OLD_RUNTIME" ] && [ "$OLD_RUNTIME" != "$DEST" ]; then
    printf '%s\n' "$OLD_RUNTIME" > "$TMP/previous-runtime-path"
    mv "$TMP/previous-runtime-path" "$BASE/previous-runtime-path"
  fi
  printf '%s\n' "$DEST" > "$TMP/runtime-path"
  mv "$TMP/runtime-path" "$BASE/runtime-path"
  POINTER_PUBLISHED=1
  cat > "$TMP/launcher" <<'SH'
#!/bin/sh
set -eu
BASE=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
RUNTIME=$(cat "$BASE/runtime-path")
exec "$RUNTIME/bycoda-host" "$@"
SH
  chmod 700 "$TMP/launcher"
  mv "$TMP/launcher" "$ENTRY"
  LAUNCHER_PUBLISHED=1
}

# A failed update or repair must leave the previous Host serving: restore the
# pointer and launcher if already published and re-register the previous service
# when the prior registration was removed or replaced without restoring the same runtime.
on_exit() {
  STATUS=$?
  if [ "$STATUS" -ne 0 ] && [ "$COMMITTED" != 1 ]; then
    if [ "$POINTER_PUBLISHED" = 1 ] && [ -n "$OLD_RUNTIME" ]; then
      if ! { printf '%s\n' "$OLD_RUNTIME" > "$BASE/runtime-path.rollback" && mv "$BASE/runtime-path.rollback" "$BASE/runtime-path"; }; then
        echo 'Host recovery failed: could not restore previous runtime pointer.' >&2
      fi
    fi
    if [ "$LAUNCHER_PUBLISHED" = 1 ] && [ -n "$PREVIOUS_LAUNCHER" ] && [ -f "$PREVIOUS_LAUNCHER" ]; then
      if ! { cp "$PREVIOUS_LAUNCHER" "$ENTRY.rollback" && chmod 700 "$ENTRY.rollback" && mv "$ENTRY.rollback" "$ENTRY"; }; then
        echo 'Host recovery failed: could not restore previous launcher.' >&2
      fi
    fi
  fi
  if [ "$ROLLBACK" = 1 ] && [ "$STATUS" -ne 0 ]; then
    ROLLBACK=0
    if [ "$SAME_RUNTIME_REGISTERED" != 1 ]; then
      RECOVERY_BIN=
      if [ -n "$OLD_RUNTIME" ] && [ -x "$OLD_RUNTIME/bycoda-host" ]; then
        RECOVERY_BIN="$OLD_RUNTIME/bycoda-host"
      elif [ -x "$ENTRY" ]; then
        RECOVERY_BIN="$ENTRY"
      fi
      UNINSTALL_BIN=${CANDIDATE:-$RECOVERY_BIN}
      if [ -n "$RECOVERY_BIN" ] && [ -n "$UNINSTALL_BIN" ]; then
        DO_REINSTALL=0
        if [ "$UNINSTALL_FAILED" = 1 ]; then
          if ! host_may_be_running "$RECOVERY_BIN"; then
            DO_REINSTALL=1
          fi
        else
          if run_bounded 30 "$UNINSTALL_BIN" service uninstall --preserve-mode >/dev/null 2>&1; then
            DO_REINSTALL=1
          elif ! host_may_be_running "$RECOVERY_BIN"; then
            DO_REINSTALL=1
          else
            echo 'Host recovery failed: could not clear failed service registration.' >&2
          fi
        fi
        if [ "$DO_REINSTALL" = 1 ]; then
          if [ -n "$ARCHIVE" ]; then
            if ! run_bounded 30 "$RECOVERY_BIN" service install --port "$HOST_PORT" >/dev/null 2>&1; then
              echo 'Host recovery failed: could not restore previous service registration.' >&2
            fi
          else
            if ! run_bounded 30 "$RECOVERY_BIN" service install --ssh-setup --port "$HOST_PORT" >/dev/null 2>&1; then
              echo 'Host recovery failed: could not restore previous service registration.' >&2
            fi
          fi
        fi
      fi
    fi
  fi
  [ -z "$TMP" ] || rm -rf "$TMP"
  if [ -n "$SSH_LOCK" ] && [ "$(cat "$SSH_LOCK" 2>/dev/null || true)" = "$$" ]; then
    rm -f "$SSH_LOCK"
  fi
  return "$STATUS"
}
trap on_exit EXIT

# The local installer already owns app-install.lock. An SSH upgrade may have
# been approved before the local installer won. Recheck the serving runtime
# under that same lock, before unpacking or removing anything.
if [ "${BYCODA_HOST_SSH_UPGRADE:-0}" = 1 ]; then
  mkdir -p "$BASE"
  take_install_lock() { (set -C; printf '%s\n' "$$" > "$BASE/app-install.lock") 2>/dev/null; }
  if ! take_install_lock; then
    # A killed installer or a reboot leaves its lock behind. Reclaim it once.
    OWNER=$(cat "$BASE/app-install.lock" 2>/dev/null || true)
    case "$OWNER" in
      '' | *[!0-9]*) ;;
      *) kill -0 "$OWNER" 2>/dev/null || rm -f "$BASE/app-install.lock" ;;
    esac
    take_install_lock || {
      echo 'Another host installation is running. Try again shortly.' >&2
      exit 1
    }
  fi
  SSH_LOCK="$BASE/app-install.lock"
  trap 'exit 130' HUP INT TERM
  OLD_RUNTIME=$(cat "$BASE/runtime-path" 2>/dev/null || true)
  if [ -x "$ENTRY" ]; then
    EXISTED=1
    if [ "${BYCODA_HOST_REPAIR:-0}" != 1 ] && [ -n "$OLD_RUNTIME" ] && [ -x "$OLD_RUNTIME/bycoda-host" ]; then
      LIVE="$OLD_RUNTIME/bycoda-host"
      INSTALLED_VERSION=$(run_bounded 5 "$LIVE" --version 2>/dev/null || true)
      if awk -v have="$INSTALLED_VERSION" -v want="$VERSION" 'BEGIN {
        if (have !~ /^[0-9]+[.][0-9]+[.][0-9]+$/ || want !~ /^[0-9]+[.][0-9]+[.][0-9]+$/) exit 1
        split(have,a,"[.]"); split(want,b,"[.]")
        for (i=1;i<=3;i++) if (a[i]+0 != b[i]+0) exit (a[i]+0 < b[i]+0)
        exit 0
      }'; then
        if INFO=$(run_bounded 5 "$LIVE" connection-info 2>/dev/null); then
          printf '%s\n' "$INFO"
          exit 0
        fi
        if [ "$INSTALLED_VERSION" != "$VERSION" ]; then
          echo 'A newer Host is installed but did not answer.' >&2
          exit 1
        fi
      fi
    fi
  fi
fi

if [ ! -x "$ENTRY" ] || [ "$FORCE_UPGRADE" = 1 ] || [ "$STAGE_ONLY" = 1 ]; then
  [ -n "$ARCHIVE" ] || [ -n "$RELEASE" ] || { echo 'bycoda host distribution is not configured. Set BYCODA_HOST_RELEASE_URL when building the desktop, or install an bycoda host package manually.' >&2; exit 1; }
  case "$(uname -s)" in Darwin) OS=darwin ;; Linux) OS=linux ;; *) echo 'bycoda Host supports Linux and macOS.' >&2; exit 1 ;; esac
  case "$(uname -m)" in arm64|aarch64) ARCH=arm64 ;; x86_64|amd64) ARCH=x64 ;; *) echo 'Unsupported host architecture.' >&2; exit 1 ;; esac
  FILE="bycoda-host-$OS-$ARCH.tar.gz"
  mkdir -p "$BASE/runtime"
  TMP=$(mktemp -d "$BASE/runtime/.install.XXXXXXXX")
  trap 'exit 130' HUP INT TERM
  download() {
    if command -v curl >/dev/null 2>&1; then
      curl --proto '=https' --proto-redir '=https' -fLsS --connect-timeout 15 --speed-limit 10240 --speed-time 60 "$1" -o "$2"
    elif command -v wget >/dev/null 2>&1; then
      wget --https-only --timeout=180 -nv -O "$2" "$1"
    else
      echo 'Install curl or wget on this host and reconnect.' >&2; exit 1
    fi
  }
  if [ -n "$ARCHIVE" ]; then
    cp "$ARCHIVE" "$TMP/$FILE" && cp "$ARCHIVE.sha256" "$TMP/checksum" || { echo 'The bundled bycoda Host package is missing.' >&2; exit 1; }
  elif ! download "$RELEASE/$FILE" "$TMP/$FILE" || ! download "$RELEASE/$FILE.sha256" "$TMP/checksum"; then
    echo "Could not download the bycoda Host package for version $VERSION from $RELEASE. Check that this server can reach it over HTTPS (proxy, firewall, DNS), or that this bycoda release includes host packages." >&2; exit 1
  fi
  EXPECTED=$(awk 'NR == 1 {print $1}' "$TMP/checksum")
  case "$EXPECTED" in *[!0-9a-f]*|'') echo 'Invalid host package checksum.' >&2; exit 1 ;; esac
  [ "${#EXPECTED}" -eq 64 ] || exit 1
  if command -v shasum >/dev/null 2>&1; then
    ACTUAL=$(shasum -a 256 "$TMP/$FILE" | awk '{print $1}')
  elif command -v sha256sum >/dev/null 2>&1; then
    ACTUAL=$(sha256sum "$TMP/$FILE" | awk '{print $1}')
  else
    echo 'Install shasum or sha256sum on this host and reconnect.' >&2; exit 1
  fi
  [ "$EXPECTED" = "$ACTUAL" ] || { echo 'bycoda Host package checksum mismatch.' >&2; exit 1; }
  DEST="$BASE/runtime/$VERSION-$OS-$ARCH-$(basename "$TMP")"
  if [ "${BYCODA_HOST_REUSE_PACKAGE:-0}" = 1 ] || [ "$STAGE_ONLY" = 1 ]; then
    DEST="$BASE/runtime/$VERSION-$OS-$ARCH-package-$EXPECTED"
  fi
  if [ -e "$DEST" ]; then
    # Only reuse a completely extracted package whose files still match the
    # inventory made from the checksum-verified archive. Never overwrite a
    # package that a service may still be using.
    [ -f "$DEST/.package-files.sha256" ] || { echo 'The cached host package is incomplete. Reinstall the host with the local update coordinator.' >&2; exit 1; }
    if command -v shasum >/dev/null 2>&1; then
      (cd "$DEST" && shasum -a 256 -c .package-files.sha256) >/dev/null || { echo 'The cached host package changed. Reinstall the host with the local update coordinator.' >&2; exit 1; }
    else
      (cd "$DEST" && sha256sum -c .package-files.sha256) >/dev/null || { echo 'The cached host package changed. Reinstall the host with the local update coordinator.' >&2; exit 1; }
    fi
  else
    mkdir "$TMP/unpacked"
    tar -xzf "$TMP/$FILE" -C "$TMP/unpacked"
    [ "$("$TMP/unpacked/bycoda-host" --version)" = "$VERSION" ] || { echo 'bycoda Host version mismatch.' >&2; exit 1; }
    if [ "${BYCODA_HOST_REUSE_PACKAGE:-0}" = 1 ] || [ "$STAGE_ONLY" = 1 ]; then
      if command -v shasum >/dev/null 2>&1; then
        (cd "$TMP/unpacked" && find . -type f -exec shasum -a 256 {} +) > "$TMP/package-files.sha256"
      else
        (cd "$TMP/unpacked" && find . -type f -exec sha256sum {} +) > "$TMP/package-files.sha256"
      fi
      mv "$TMP/package-files.sha256" "$TMP/unpacked/.package-files.sha256"
    fi
    # Atomic publication also leaves failed installs reusable on the next try.
    mv "$TMP/unpacked" "$DEST"
  fi
  [ "$("$DEST/bycoda-host" --version)" = "$VERSION" ] || exit 1
  [ "$STAGE_ONLY" != 1 ] || exit 0
  # Keep a real wrapper (rather than a symlink): it resolves the packaged Node
  # relative to the versioned executable, not this bin directory.
  # The replaced runtime stays one install longer: sessions started from it
  # (and a rollback) may still launch its files.
  OLD_RUNTIME=$(cat "$BASE/runtime-path" 2>/dev/null || true)
  CANDIDATE="$DEST/bycoda-host"
  NEED_PUBLISH=1
  if [ "$NO_SERVICE" = 1 ]; then
    if [ ! -f "$BASE/lifecycle.json" ]; then
      "$DEST/bycoda-host" service uninstall --initialize-app
    fi
    "$DEST/bycoda-host" app-runtime-prepare
    publish_runtime
    COMMITTED=1
    NEED_PUBLISH=0
  fi
fi

if [ -z "$CANDIDATE" ]; then
  if [ -n "$OLD_RUNTIME" ] && [ -x "$OLD_RUNTIME/bycoda-host" ]; then
    CANDIDATE="$OLD_RUNTIME/bycoda-host"
    DEST="$OLD_RUNTIME"
  else
    CANDIDATE="$ENTRY"
  fi
fi

if [ "$NO_SERVICE" != 1 ]; then
  APP_MODE=0
  if grep -Eq '"mode"[[:space:]]*:[[:space:]]*"app"' "$BASE/lifecycle.json" 2>/dev/null; then
    APP_MODE=1
  fi
  if [ "$APP_MODE" != 1 ] && [ "$EXISTED" = 1 ] && { [ "$FORCE_UPGRADE" = 1 ] || [ "${BYCODA_HOST_REPAIR:-0}" = 1 ] || { [ -n "$OLD_RUNTIME" ] && [ -n "$DEST" ] && [ "$OLD_RUNTIME" != "$DEST" ]; }; }; then
    ROLLBACK=1
  fi
  if [ "$EXISTED" = 1 ] && { [ "$FORCE_UPGRADE" = 1 ] || [ "${BYCODA_HOST_REPAIR:-0}" = 1 ]; } && [ "$APP_MODE" != 1 ]; then
    PRIOR_SERVICE_REMOVED=1
    if ! "$CANDIDATE" service uninstall --preserve-mode >/dev/null; then
      UNINSTALL_FAILED=1
      exit 1
    fi
  fi
  if [ -n "$ARCHIVE" ]; then
    "$CANDIDATE" service install --port "$HOST_PORT" >/dev/null
    if [ -n "$OLD_RUNTIME" ] && [ "$OLD_RUNTIME" = "$DEST" ]; then
      SAME_RUNTIME_REGISTERED=1
    fi
    CONNECTION_INFO=$("$CANDIDATE" connection-info)
  else
    INSTALLED=$("$CANDIDATE" service install --ssh-setup --port "$HOST_PORT")
    if [ -n "$OLD_RUNTIME" ] && [ "$OLD_RUNTIME" = "$DEST" ]; then
      SAME_RUNTIME_REGISTERED=1
    fi
    case "$INSTALLED" in
      *'"enabledBackgroundService":true'*) CONNECTION_INFO=$("$CANDIDATE" connection-info --background-service-enabled) ;;
      *) CONNECTION_INFO=$("$CANDIDATE" connection-info) ;;
    esac
  fi
  if [ "$NEED_PUBLISH" = 1 ]; then
    publish_runtime
    NEED_PUBLISH=0
  fi
  COMMITTED=1
  ROLLBACK=0
  printf '%s\n' "$CONNECTION_INFO"
fi
ROLLBACK=0
# Every install unpacks a fresh runtime (with its Node engine) beside the old
# ones. Now that the new host answers, drop the others, except the previous
# runtime, a runtime that a registered service definition still launches and
# installs still in progress.
# Runtimes are compared by folder name: they all live directly in runtime/,
# while recorded paths may spell $BASE differently (symlinks, earlier installs).
RUNTIME=$(cat "$BASE/runtime-path")
CURRENT=$(basename "$RUNTIME")
PREVIOUS=$(cat "$BASE/previous-runtime-path" 2>/dev/null || true)
KEEP=${PREVIOUS:+$(basename "$PREVIOUS")}
REGISTERED=$(cat "$HOME/Library/LaunchAgents/com.bycoda.host.plist" "$HOME/.config/systemd/user/bycoda-host.service" 2>/dev/null || true)
if [ -n "$CURRENT" ] && [ -d "$BASE/runtime/$CURRENT" ]; then
  for OLD in "$BASE"/runtime/*/; do
    OLD=${OLD%/}
    [ -d "$OLD" ] || continue
    NAME=$(basename "$OLD")
    [ "$NAME" != "$CURRENT" ] || continue
    [ "$NAME" != "$KEEP" ] || continue
    case "$REGISTERED" in *"$NAME"*) continue ;; esac
    rm -rf "$OLD" || true
  done
fi
