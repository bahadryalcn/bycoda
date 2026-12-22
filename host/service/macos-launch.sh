#!/bin/sh
# Starts the login service's Host through the installed desktop app.
# macOS assigns Accessibility, Screen Recording and folder access to the process
# launchd started, so a directly started Node never gets what the owner granted
# to bycoda. The app may live in any folder. Only an app that declares the
# launcher is used: an older one would open its window instead. Without such an
# app the Host starts directly.
use() {
  app=$1
  shift
  launcher="$app/Contents/MacOS/bycoda"
  if [ -x "$launcher" ] && grep -q BycodaHostLauncher "$app/Contents/Info.plist" 2>/dev/null; then
    exec "$launcher" host-service "$@"
  fi
}

# The app records its folder each time it opens.
recorded=$(cat "$HOME/.bycoda-host/app-path" 2>/dev/null)
[ -z "$recorded" ] || use "$recorded" "$@"
use /Applications/bycoda.app "$@"
use "$HOME/Applications/bycoda.app" "$@"

# Not opened since it was installed or moved: ask Spotlight, for at most five
# seconds. Trashed copies and mounted disk images can disappear.
found=$(perl -e 'alarm 5; exec @ARGV' mdfind "kMDItemCFBundleIdentifier == 'com.bycoda.desktop'" 2>/dev/null)
set -f
IFS='
'
for candidate in $found; do
  case "$candidate" in
    */.Trash/* | /Volumes/*) ;;
    *) use "$candidate" "$@" ;;
  esac
done
exec "$@"
