"""Idle-only host/app installation. Spawned headlessly by local_update.py."""
import hashlib
import json
import contextlib
import os
import pathlib
import plistlib
import re
import shlex
import shutil
import sqlite3
import sys
import tempfile
import time
import traceback
import urllib.request

from local_update_lib import (alive, backup, count, digest, lock, ps, ps_quote,
                              read_json, run, safe_child, tree_hashes, verify_tree, write_json, windows_binary_digest, PRODUCT_IDENTITY, package_identity, package_components)

BASE = pathlib.Path.home() / PRODUCT_IDENTITY['hostDirectory']
MAC_APPLICATIONS = pathlib.Path('/Applications')

def mac_app_update_paths(app, package_id):
    # Keep atomic renames on the Applications volume without exposing rollback
    # or staging bundles as additional apps to LaunchServices/Spotlight.
    archive = app.parent / '.bycoda-update.noindex'
    job = safe_child(archive, package_id)
    job.mkdir(parents=True, exist_ok=True)
    (archive / '.metadata_never_index').touch(exist_ok=True)
    return job / 'previous.bundle', job / 'staged.bundle'

def prune_superseded_rollbacks(release, component, package_id, applications=None):
    """Only the newest install keeps recovery data (database backups, the previous app
    installation or bundle); older packages' copies are superseded and would otherwise
    grow without bound and make reinstalling an earlier package look like an interrupted
    update. Best effort: a failed prune never fails a finished install."""
    name = 'rollback-' + component
    if release.parent.name != 'runs' or not (release / name).is_dir():
        return
    for other in release.parent.iterdir():
        target = other / name
        if other == release or not target.is_dir() or (target / 'windows-recovery.json').exists():
            continue
        shutil.rmtree(target, ignore_errors=True)
    if component == 'app' and os.name != 'nt':
        archive = (applications or MAC_APPLICATIONS) / '.bycoda-update.noindex'
        if archive.is_dir():
            for job in archive.iterdir():
                if job.is_dir() and job.name != package_id and (job / 'previous.bundle').is_dir():
                    shutil.rmtree(job / 'previous.bundle', ignore_errors=True)
                    with contextlib.suppress(OSError):
                        job.rmdir()

def prune_superseded_runs(release, jobs=None):
    """Delete run directories and archived installers of builds that an install replaced.
    A run stays when it is the current one, newer than it (a build or install may still be
    waiting), unfinished (no manifest), referenced by an unfinished install job, or still
    holds recovery data (any rollback-* directory, which prune_superseded_rollbacks has already
    cleared for superseded packages of the installed component). Best effort."""
    runs = release.parent
    if runs.name != 'runs':
        return
    jobs = jobs if jobs is not None else BASE / 'update-jobs'
    busy = set()
    for job in jobs.glob('*.json') if jobs.is_dir() else ():
        with contextlib.suppress(OSError, ValueError):
            record = read_json(job)
            if isinstance(record, dict) and record.get('state') not in ('installed', 'failed'):
                busy.add(record.get('id'))
    # The manifest is written once per build, so its age orders builds even when a package is
    # reinstalled later and touches its directory.
    try:
        current = (release / 'manifest.json').stat().st_mtime
    except OSError:
        return
    pruned, kept = set(), set()
    for other in runs.iterdir():
        run_id = other.name.removesuffix('-host')
        try:
            manifest = other / 'manifest.json'
            superseded = (other != release and other.is_dir() and manifest.is_file()
                          and manifest.stat().st_mtime < current
                          and read_json(manifest).get('id') not in busy and other.name not in busy
                          and not any(child.name.startswith('rollback-') for child in other.iterdir()))
        except (OSError, ValueError, AttributeError):
            superseded = False
        if not superseded:
            kept.add(run_id)
            continue
        shutil.rmtree(other, ignore_errors=True)
        if other.exists():
            kept.add(run_id)
        else:
            pruned.add(run_id)
    packages = runs.parent / 'packages'
    if not packages.is_dir():
        return
    for run_id in pruned - kept:
        for package in packages.iterdir():
            if f'_{run_id}_' in package.name:
                if package.is_dir():
                    shutil.rmtree(package, ignore_errors=True)
                else:
                    with contextlib.suppress(OSError):
                        package.unlink()

def desktop_db():
    return (pathlib.Path(os.environ['APPDATA']) / 'com.bycoda.desktop/bycoda.db'
            if os.name == 'nt' else pathlib.Path.home() / 'Library/Application Support/com.bycoda.desktop/bycoda.db')

def windows_app_process_filter(app):
    # Earlier products use other identifiers and data; they are never closed here.
    paths = [app]
    allowed = '@(' + ','.join(ps_quote(path) for path in paths) + ')'
    return (f'Get-Process | Where-Object {{ $_.ProcessName -eq "{PRODUCT_IDENTITY["binaryName"]}" '
            f'-and {allowed} -contains $_.Path }}')

def windows_instance_pipe(app):
    """The running app's single-instance pipe, as src-tauri/src/windows_instance.rs `pipe_name`
    derives it for a release launch without arguments."""
    identifier = PRODUCT_IDENTITY['bundleIdentifier']
    name = hashlib.sha256()
    for value in (identifier, os.path.join(os.environ.get('APPDATA', ''), identifier), str(app), 'release'):
        name.update(value.lower().encode('utf-8') + b'\0')
    return '\\\\.\\pipe\\bycoda-relaunch-' + name.hexdigest()

def request_windows_app_quit(app, process_filter, seconds=20):
    """Ask the running app to quit through its own save run, which leaves its native buffers
    clean; a forced stop left one dirty predecessor per update. A build without the quit signal
    ignores it, and False sends the caller to its forced stop as before."""
    if os.name != 'nt':
        return False
    try:
        with open(windows_instance_pipe(app), 'wb', buffering=0) as pipe:
            pipe.write(b'\x03')
    except OSError:
        return False
    while seconds > 0:
        interval = min(seconds, 50)
        if ps(f'$running = @({process_filter}); '
              f'if ($running.Count) {{ $running | Wait-Process -Timeout {interval} -ErrorAction SilentlyContinue }}; '
              f'@({process_filter}).Count') == '0':
            return True
        seconds -= interval
    return False

APP_INSTALL_COMPLETED = 'install-completed.json'

def discard_completed_app_snapshot(rollback, mac_saved=None):
    """A finished install keeps its recovery data until a later package supersedes it. If the
    app is then replaced another way (the in-app updater, a release installer) and this package
    is installed again, that data describes a completed install, not an interrupted one: drop it
    so a fresh snapshot is taken. A failed rollback's recovery data is never touched."""
    marker = rollback / APP_INSTALL_COMPLETED
    if not marker.is_file() or (rollback / 'windows-recovery.json').exists():
        return False
    for stale in (rollback / 'installation', mac_saved):
        if stale is not None and stale.exists():
            shutil.rmtree(stale)
    for stale in (rollback / 'windows-installation-hashes.json', rollback / 'desktop.db'):
        stale.unlink(missing_ok=True)
    # Last, so an interrupted cleanup is simply repeated by the next attempt.
    marker.unlink()
    return True

def windows_app_snapshot(app, rollback, manifest):
    """Reuse only an intact previous installation, never overwrite recovery data."""
    saved = rollback / 'installation'
    hashes_path = rollback / 'windows-installation-hashes.json'
    if saved.exists() or hashes_path.exists():
        if not saved.is_dir() or not hashes_path.is_file():
            raise RuntimeError('Incomplete Windows rollback snapshot; recovery required')
        hashes = read_json(hashes_path)
        if not isinstance(hashes, dict) or app.name not in hashes or tree_hashes(saved) != hashes:
            raise RuntimeError('Windows rollback snapshot failed integrity verification')
        if not app.exists() or tree_hashes(app.parent) != hashes:
            raise RuntimeError('Interrupted Windows update has unknown installation state; recovery required')
        return hashes, False
    if not app.exists():
        return None, False
    hashes = tree_hashes(app.parent)
    shutil.copytree(app.parent, saved)
    if tree_hashes(saved) != hashes:
        raise RuntimeError('Windows rollback snapshot failed integrity verification')
    write_json(hashes_path, hashes)
    return hashes, False

def verify_desktop_backup(path, seconds=15):
    deadline = time.monotonic() + seconds
    try:
        if seconds <= 0:
            raise RuntimeError('Database backup validation timed out')
        if path.stat().st_size == 0:
            raise RuntimeError('Empty database backup')
        with contextlib.closing(sqlite3.connect(path.resolve().as_uri() + '?mode=ro', uri=True,
                                               timeout=min(1, seconds))) as connection:
            connection.set_progress_handler(lambda: int(time.monotonic() > deadline), 1000)
            if connection.execute('PRAGMA quick_check').fetchall() != [('ok',)]:
                raise RuntimeError('Database integrity check failed')
            tables = {row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            if not {'sessions', 'in_flight_sessions'} <= tables or time.monotonic() > deadline:
                raise RuntimeError('Database backup is incomplete or validation timed out')
    except (OSError, sqlite3.Error, RuntimeError) as error:
        raise RuntimeError('Existing desktop database backup requires recovery') from error

def restore_windows_app(app, saved, hashes, rollback, process_filter):
    """Restore the complete installation, keeping the failed tree for diagnosis."""
    # Validate the recovery copy before touching the failed replacement. Keep the
    # database in APPDATA intact: an app rollback is never a database rollback.
    verify_tree(saved, hashes)
    ps(process_filter + ' | Stop-Process -Force -PassThru | Wait-Process -Timeout 30')
    recovery = pathlib.Path(tempfile.mkdtemp(
        prefix='.' + PRODUCT_IDENTITY['productName'] + '-failed-', dir=app.parent.parent))
    write_json(rollback / 'windows-recovery.json', {'failedInstallation': str(recovery / 'installation')})
    if app.parent.exists():
        app.parent.rename(recovery / 'installation')
    try:
        shutil.copytree(saved, app.parent)
        if tree_hashes(app.parent) != hashes:
            raise RuntimeError('Restored Windows installation failed integrity verification')
    except Exception:
        # Both the known-good snapshot and failed replacement remain available.
        raise RuntimeError('Windows rollback failed; recovery artifacts retained at ' + str(rollback))

def active_session_ids(database, query):
    with contextlib.closing(sqlite3.connect(database.resolve().as_uri() + '?mode=ro', uri=True, timeout=3)) as conn:
        return {row[0] for row in conn.execute(query)}

def host_active_ids(base):
    return active_session_ids(base / 'host.db', "SELECT id FROM sessions WHERE status='running' OR shell_running=1")

def host_installation_exists(base):
    return any((base / name).exists() for name in ('runtime-path', 'running.json', 'service.ps1', 'service-launcher.json'))

def host_mode(base):
    try:
        state = read_json(base / 'lifecycle.json')
    except FileNotFoundError:
        return 'service' if (base / 'runtime-path').exists() else 'app'
    if not isinstance(state, dict) or type(state.get('version')) is not int or state['version'] != 1 or state.get('mode') not in ('app', 'service'):
        raise RuntimeError('Invalid Host lifecycle.json; inspect the installation before updating it')
    return state['mode']

def unbooted_app_host(base):
    return ((base / 'lifecycle.json').is_file() and host_mode(base) == 'app' and
            not any((base / name).exists() for name in ('owner.db', 'owner.lock', 'running.json')))

def desktop_running():
    if os.name == 'nt':
        app = pathlib.Path(os.environ['LOCALAPPDATA']) / PRODUCT_IDENTITY['productName'] / (PRODUCT_IDENTITY['binaryName'] + '.exe')
        return ps('@(' + windows_app_process_filter(app) + ').Count') != '0'
    return mac_app_running(MAC_APPLICATIONS / (PRODUCT_IDENTITY['productName'] + '.app'))

def mac_app_running(app):
    """The login service runs the same executable as `bycoda host-service`; that is not the app."""
    executable = str(app / 'Contents/MacOS' / PRODUCT_IDENTITY['binaryName'])
    commands = [line.strip() for line in run(['ps', '-axww', '-o', 'command='], timeout=15).splitlines()]
    return any((command == executable or command.startswith(executable + ' ')) and
               not command.startswith(executable + ' host-service ') for command in commands)

def app_host_activity():
    with contextlib.closing(sqlite3.connect((BASE / 'host.db').resolve().as_uri() + '?mode=ro', uri=True, timeout=3)) as conn:
        return conn.execute("""SELECT
            (SELECT count(*) FROM sessions WHERE status='running' OR shell_running=1)
            + (SELECT count(*) FROM automation_runs WHERE json_extract(value, '$.status')='running')""").fetchone()[0]

def app_host_cli(runtime, *args):
    node = runtime / ('node.exe' if os.name == 'nt' else 'bin/node')
    return run([str(node), str(runtime / 'host.mjs'), *args, '--data-dir', str(BASE)], timeout=115)

def verify_offline_host(runtime, manifest, fresh):
    info = json.loads(app_host_cli(runtime, 'build-info').splitlines()[-1])
    if info.get('version') != manifest['version']:
        raise RuntimeError('Offline Host runtime version mismatch')
    if not fresh and count(BASE / 'host.db', 'pragma quick_check') != 'ok':
        raise RuntimeError('Host database integrity check failed')

def publish_app_file(path, content, mode):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, staging = tempfile.mkstemp(prefix=path.name + '-', suffix='.tmp', dir=path.parent)
    try:
        with os.fdopen(fd, 'wb') as file:
            file.write(content)
        pathlib.Path(staging).chmod(mode)
        os.replace(staging, path)
    finally:
        pathlib.Path(staging).unlink(missing_ok=True)

def app_owned_host_install(runtime, release, manifest, report):
    fresh = not (BASE / 'host.db').exists()
    if fresh and host_installation_exists(BASE) and not unbooted_app_host(BASE):
        raise RuntimeError('Existing bycoda host database is missing; installation requires recovery')
    pointer = BASE / 'runtime-path'
    launcher = BASE / 'bin' / (PRODUCT_IDENTITY['hostLauncher'] + ('.cmd' if os.name == 'nt' else ''))
    stable = BASE / 'engine' / ('node.exe' if os.name == 'nt' else 'node')
    previous = pointer.read_text(encoding='utf-8-sig').strip() if pointer.exists() else None
    rollback = release / 'rollback-host'
    rollback.mkdir(exist_ok=True)
    if not fresh:
        wait_idle(app_host_activity, report)
        backup(BASE / 'host.db', rollback / 'host.db')
        wait_idle(app_host_activity, report)
    report('installing', runtime=str(runtime))
    if not fresh:
        app_host_cli(runtime, 'app-stop', '--if-idle')
    if fresh and not (BASE / 'lifecycle.json').exists():
        app_host_cli(runtime, 'service', 'uninstall', '--initialize-app')
    saved = {}
    for path in (pointer, launcher, stable):
        if path.exists():
            saved[path] = pathlib.Path(shutil.copy2(path, rollback / path.name))
    verifying_live = False
    try:
        app_host_cli(runtime, 'app-runtime-prepare')
        verify_offline_host(runtime, manifest, fresh)
        if os.name == 'nt':
            content = ('@echo off\r\nsetlocal DisableDelayedExpansion\r\n'
                       f'"{runtime / "node.exe"}" "{runtime / "host.mjs"}" %*\r\n'
                       'exit /b %errorlevel%\r\n')
        else:
            content = '#!/bin/sh\nexec ' + shlex.quote(str(runtime / 'bin/node')) + ' ' + shlex.quote(str(runtime / 'host.mjs')) + ' "$@"\n'
        publish_app_file(launcher, content.encode('utf-8'), 0o755)
        publish_app_file(pointer, (str(runtime) + '\n').encode('utf-8'), 0o600)
        if desktop_running():
            report('verifying-app-host', runtime=str(runtime))
            verifying_live = True
            verify_host(runtime)
    except Exception:
        if verifying_live:
            report('installing', runtime=str(runtime))
            app_host_cli(runtime, 'app-stop', '--if-idle')
        for path, mode in ((stable, 0o700), (launcher, 0o755), (pointer, 0o600)):
            if path in saved:
                publish_app_file(path, saved[path].read_bytes(), mode)
            else:
                path.unlink(missing_ok=True)
        raise
    pruned = prune_host_runtimes(runtime, previous) if previous else []
    report('installed', runtime=str(runtime), **({'firstInstall': True} if fresh else {}),
           **({'prunedRuntimes': pruned} if pruned else {}),
           **installed_identity(manifest, runtime / 'bycoda-host.mjs', host=True))

def app_active_count(base, desktop):
    active = active_session_ids(desktop, 'SELECT session_id FROM in_flight_sessions') if desktop is not None else set()
    if (base / 'host.db').exists() or (host_installation_exists(base) and not unbooted_app_host(base)):
        active.update(host_active_ids(base))
    return len(active)

def wait_idle(read_count, report, phase='waiting'):
    last = object()
    while True:
        try:
            active = read_count()
        except Exception:
            active = None  # A read error is never proof that the app/host is idle.
        if active != last:
            report(phase, activeSessions=active)
            last = active
        if active == 0:
            return
        time.sleep(5)

def lifecycle(action):
    state = read_json(BASE / 'running.json')
    request = urllib.request.Request(f'http://127.0.0.1:{state["port"]}/lifecycle',
                                    data=json.dumps({'action': action}).encode(),
                                    headers={'Authorization': 'Bearer ' + state['secret']})
    with urllib.request.urlopen(request, timeout=15) as response:
        response.read()
    return state['pid']


def stop_windows_host():
    """An already-exited host has no lifecycle endpoint to stop. A live PID
    still requires successful shutdown; a network error never means idle."""
    state = read_json(BASE / 'running.json')
    old_pid = state['pid']
    if alive(old_pid):
        old_pid = lifecycle('stop')
        deadline = time.monotonic() + 30
        while alive(old_pid) and time.monotonic() < deadline:
            time.sleep(0.5)
        if alive(old_pid):
            raise RuntimeError('Old host did not stop; service paths left unchanged')
    return state['port']


def prepare_posix_node(runtime):
    source = runtime / 'bin/node'
    engine = BASE / 'engine'
    node = engine / 'node'
    expected = digest(source)
    if node.exists() and digest(node) == expected:
        return node
    engine.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd, staged_path = tempfile.mkstemp(prefix='node-', suffix='.tmp', dir=engine)
    os.close(fd)
    staged = pathlib.Path(staged_path)
    try:
        shutil.copyfile(source, staged)
        if digest(staged) != expected:
            raise RuntimeError('The staged host engine checksum changed')
        staged.chmod(0o700)
        os.replace(staged, node)
    finally:
        staged.unlink(missing_ok=True)
    return node

def prune_host_runtimes(current, previous):
    """Removes Host runtimes other than the one just installed and the one it replaced.

    The previous runtime stays: sessions started from it and a rollback may still launch
    it. An old node.exe that is still exiting keeps its folder locked; the next install
    removes it. Folders are compared by name, they all live directly in runtime/. A
    failure here never fails the install."""
    root = BASE / 'runtime'
    keep = {pathlib.Path(current).name, pathlib.Path(previous).name}
    removed = []
    try:
        entries = [entry for entry in root.iterdir() if entry.is_dir() and not entry.is_symlink()]
    except OSError:
        return removed
    for entry in entries:
        if entry.name.startswith('.') or entry.name in keep:
            continue
        shutil.rmtree(entry, ignore_errors=True)
        if not entry.exists():
            removed.append(entry.name)
    return removed

def installed_windows_host_port():
    try:
        port = read_json(BASE / 'running.json')['port']
    except FileNotFoundError:
        try:
            config = read_json(BASE / 'service-launcher.json')
        except FileNotFoundError:
            service = (BASE / 'service.ps1').read_text(encoding='utf-8-sig')
            match = re.search(r"--port'?\s+'?(\d+)", service)
            if not match:
                raise RuntimeError('Cannot recover the installed host port')
            port = int(match.group(1))
        else:
            if pathlib.Path(config['directory']).resolve() != BASE.resolve():
                raise RuntimeError('Installed host launcher configuration belongs to another directory')
            port = config['port']
    if type(port) is not int or not 1 <= port <= 65535:
        raise RuntimeError('Installed host port is invalid; recovery required')
    return port

def host_install(release, manifest, report):
    source = release / 'host'
    verify_tree(source, manifest['hostHashes'])
    runtime = safe_child(BASE / 'runtime', manifest['version'] + '-' + manifest['platform'] + '-' + manifest['id'])
    if runtime.exists():
        verify_tree(runtime, manifest['hostHashes'])
    else:
        shutil.copytree(source, runtime)
    if host_mode(BASE) == 'app':
        app_owned_host_install(runtime, release, manifest, report)
        return
    if not (BASE / 'host.db').exists():
        # A fresh, independent product has no previous database to read. Never
        # reinterpret a missing DB for an existing installation as idle.
        if host_installation_exists(BASE):
            raise RuntimeError('Existing bycoda host database is missing; installation requires recovery')
        launcher = PRODUCT_IDENTITY['hostLauncher'] + ('.cmd' if os.name == 'nt' else '')
        (BASE / 'bin').mkdir(parents=True, exist_ok=True)
        if os.name == 'nt':
            content = '@echo off\r\nsetlocal DisableDelayedExpansion\r\n"'+str(runtime/'node.exe')+'" "'+str(runtime/'host.mjs')+'" %*\r\nexit /b %errorlevel%\r\n'
        else:
            import shlex
            content = '#!/bin/sh\nexec ' + shlex.quote(str(runtime/'bin/node')) + ' ' + shlex.quote(str(runtime/'host.mjs')) + ' "$@"\n'
        (BASE / 'bin' / launcher).write_text(content, encoding='utf-8')
        if os.name != 'nt':
            (BASE / 'bin' / launcher).chmod(0o755)
        (BASE / 'runtime-path').write_text(str(runtime)+'\n', encoding='utf-8')
        node = runtime / ('node.exe' if os.name == 'nt' else 'bin/node')
        run([str(node), str(runtime/'host.mjs'), 'service', 'install', '--data-dir', str(BASE),
             '--port', str(PRODUCT_IDENTITY['hostPort'])])
        verify_host(runtime)
        report('installed', runtime=str(runtime), firstInstall=True,
               **installed_identity(manifest, runtime / 'bycoda-host.mjs', host=True))
        return
    wait_idle(lambda: len(host_active_ids(BASE)), report)
    rollback = release / 'rollback-host'
    rollback.mkdir(exist_ok=True)
    backup(BASE / 'host.db', rollback / 'host.db')
    configs = [BASE / 'runtime-path']
    if os.name == 'nt':
        configs += [BASE / 'service.ps1', BASE / 'service-launcher.json', BASE / 'bin/bycoda-host.cmd']
    else:
        configs += [pathlib.Path.home() / 'Library/LaunchAgents/com.bycoda.host.plist']
    saved_configs, missing_configs = [], []
    for path in configs:
        if os.name == 'nt' and path.name != 'runtime-path' and not path.exists():
            missing_configs.append(path)
        else:
            shutil.copy2(path, rollback / path.name)
            saved_configs.append(path)
    previous = (BASE / 'runtime-path').read_text(encoding='utf-8-sig').strip()
    wait_idle(lambda: len(host_active_ids(BASE)), report)
    report('installing', runtime=str(runtime))
    if os.name == 'nt':
        # Use the new CLI's graceful shutdown + owned launcher-tree cleanup.
        # A legacy host can have removed running.json but still hold host.log.
        port = installed_windows_host_port()
        node = runtime / 'node.exe'
        entry = runtime / 'host.mjs'
        run([str(node), str(entry), 'service', 'uninstall', '--preserve-mode', '--data-dir', str(BASE)])
        try:
            run([str(node), str(entry), 'service', 'install', '--data-dir', str(BASE), '--port', str(port)])
            verify_host(runtime)
            for path in configs:
                if path.name == 'runtime-path':
                    path.write_text(str(runtime)+'\n', encoding='utf-8')
                elif path.name == 'bycoda-host.cmd':
                    content = '@echo off\r\nsetlocal DisableDelayedExpansion\r\n"'+str(runtime/'node.exe')+'" "'+str(runtime/'host.mjs')+'" %*\r\nexit /b %errorlevel%\r\n'
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_text(content, encoding='utf-8')
        except Exception:
            run([str(node), str(entry), 'service', 'uninstall', '--preserve-mode', '--data-dir', str(BASE)])
            for path in saved_configs:
                shutil.copy2(rollback / path.name, path)
            for path in missing_configs:
                path.unlink(missing_ok=True)
            # The previous CLI reinstalls its own stable Node and, for native
            # launchers, its matching engine helper from the retained runtime.
            run([str(pathlib.Path(previous)/'node.exe'), str(pathlib.Path(previous)/'host.mjs'),
                 'service', 'install', '--data-dir', str(BASE), '--port', str(port)])
            raise
    else:
        plist = configs[-1]
        with plist.open('rb') as f:
            config = plistlib.load(f)
        # The executable now lives outside the versioned package. Derive the
        # previous package from host.mjs, never from engine/node.
        entry = next(index for index, arg in enumerate(config['ProgramArguments'])
                     if arg.endswith('/host.mjs') or arg.endswith('\\host.mjs'))
        actual_previous = str(pathlib.Path(config['ProgramArguments'][entry]).parent)
        config['ProgramArguments'] = [arg.replace(actual_previous, str(runtime)) for arg in config['ProgramArguments']]
        config['EnvironmentVariables']['PATH'] = config['EnvironmentVariables']['PATH'].replace(actual_previous, str(runtime))
        domain = f'gui/{os.getuid()}'
        # Older service files lack it; launchd then throttles the Host's CPU and disk.
        config['ProcessType'] = 'Interactive'
        run(['launchctl', 'bootout', domain, str(plist)])
        try:
            # The package's launcher gives the Host bycoda's macOS privacy access.
            launcher = runtime / 'macos-launch.sh'
            config['ProgramArguments'][:entry] = [
                *(['/bin/sh', str(launcher)] if launcher.is_file() else []), str(prepare_posix_node(runtime))]
            with plist.open('wb') as f:
                plistlib.dump(config, f)
            (BASE / 'runtime-path').write_text(str(runtime)+'\n')
            run(['launchctl', 'bootstrap', domain, str(plist)])
            verify_host(runtime)
        except Exception:
            try:
                run(['launchctl', 'bootout', domain, str(plist)])
            except Exception:
                pass
            for path in configs:
                shutil.copy2(rollback / path.name, path)
            # A legacy plist may still point at its packaged Node. Restoring the
            # engine is required when the previous plist used the stable path.
            with plist.open('rb') as f:
                restored = plistlib.load(f)
            if str(BASE / 'engine/node') in restored['ProgramArguments']:
                prepare_posix_node(pathlib.Path(previous))
            run(['launchctl', 'bootstrap', domain, str(plist)])
            raise
    pruned = prune_host_runtimes(runtime, previous)
    report('installed', runtime=str(runtime), **({'prunedRuntimes': pruned} if pruned else {}),
           **installed_identity(manifest, runtime / 'bycoda-host.mjs', host=True))

def installed_identity(manifest, binary, host=False):
    """An observed executable receipt; no credentials or runtime authentication."""
    result = {'binaryPath': str(binary.resolve()),
              'binaryHash': digest(binary) if host or os.name != 'nt' else windows_binary_digest(binary),
              'binaryHashKind': 'sha256' if host or os.name != 'nt' else 'tauri-normalized-sha256'}
    if manifest.get('buildIdentity'):
        result['buildIdentity'] = manifest['buildIdentity']
    return result

def verify_windows_host_process(runtime, pid):
    path = ps(f'(Get-Process -Id {pid}).Path')
    executable = pathlib.Path(path).resolve()
    # Archived packages still launch their own Node. New hosts retain a stable
    # firewall identity, but must run the selected package with matching bytes.
    if executable not in ((runtime / 'node.exe').resolve(),
                          (BASE / 'engine/node.exe').resolve()):
        raise RuntimeError('Unexpected host runtime process')
    if digest(executable) != digest(runtime / 'node.exe'):
        raise RuntimeError('Unexpected host Node engine checksum')
    command = ps(f'(Get-CimInstance Win32_Process -Filter "ProcessId = {pid}").CommandLine')
    entry = re.escape(str(runtime / 'host.mjs'))
    if not re.search(r'(?:^|\s)(?:"' + entry + r'"|' + entry + r')(?=\s|$)',
                     command, re.IGNORECASE):
        raise RuntimeError('Unexpected host entry point')


def verify_host(runtime):
    # A host with a large database starts slowly (legacy cleanup on its first start) and
    # `pragma quick_check` alone took 23 s on the owner's 64 MB-WAL database; a 30 s window
    # reported a healthy host as failed and left its rollback half applied (2026-11-09).
    deadline = time.monotonic() + 180
    while time.monotonic() < deadline:
        try:
            pid = lifecycle('status')
            if not alive(pid):
                raise RuntimeError('Host PID exited')
            if os.name == 'nt':
                verify_windows_host_process(runtime, pid)
            else:
                command = run(['ps', '-p', str(pid), '-o', 'command='])
                if str(runtime / 'host.mjs') not in command:
                    raise RuntimeError('Unexpected host runtime process')
            if count(BASE / 'host.db', 'pragma quick_check') != 'ok':
                raise RuntimeError('Host database integrity check failed')
            return
        except Exception:
            time.sleep(1)
    raise RuntimeError('New host did not pass runtime/health/database checks')

def app_install(release, manifest, report):
    owned_host = host_mode(BASE) == 'app'
    windows = os.name == 'nt'
    app = (pathlib.Path(os.environ['LOCALAPPDATA']) / PRODUCT_IDENTITY['productName'] /
           (PRODUCT_IDENTITY['binaryName']+'.exe') if windows else
           MAC_APPLICATIONS/(PRODUCT_IDENTITY['productName']+'.app'))
    first_install = not app.exists()
    has_database = desktop_db().exists()
    if app.exists() and not desktop_db().exists():
        raise RuntimeError('Existing bycoda desktop database is missing; installation requires recovery')
    verify_tree(release if windows else release / (PRODUCT_IDENTITY['productName']+'.app'), manifest['appHashes'])
    # Give the turn scheduling this update time to persist its final reply.
    time.sleep(30)
    def active():
        desktop = desktop_db()
        return app_active_count(BASE, desktop if has_database or desktop.exists() else None)

    wait_idle(active, report)
    rollback = release / 'rollback-app'
    rollback.mkdir(exist_ok=True)
    discard_completed_app_snapshot(rollback, None if windows else mac_app_update_paths(app, manifest['id'])[0])
    if has_database:
        if (rollback / 'desktop.db').exists():
            verify_desktop_backup(rollback / 'desktop.db')
        else:
            backup(desktop_db(), rollback / 'desktop.db')
    if windows:
        app = pathlib.Path(os.environ['LOCALAPPDATA']) / PRODUCT_IDENTITY['productName']/(PRODUCT_IDENTITY['binaryName']+'.exe')
        saved = rollback / 'installation'
        previous_hashes, already_installed = windows_app_snapshot(app, rollback, manifest)
        if already_installed:
            report('installed', version=manifest['version'], **installed_identity(manifest, app))
            return
        app_q = ps_quote(app)
        process_filter = windows_app_process_filter(app)
        was_running = ps('@(' + process_filter + ').Count') != '0'
        wait_idle(active, report)
        report('installing')
        if not (request_windows_app_quit(app, process_filter, seconds=65) if owned_host else
                request_windows_app_quit(app, process_filter)):
            if owned_host and was_running and (BASE / 'runtime-path').exists():
                raise RuntimeError('App did not finish quitting its Host; app installation canceled')
            ps(process_filter + ' | ForEach-Object { [void]$_.CloseMainWindow() }')
            time.sleep(5)
        if active() != 0:
            # The app already exited; bring it back instead of leaving the owner without it.
            if was_running:
                ps(f'Start-Process -FilePath {app_q}')
            raise RuntimeError('A new turn started; app installation canceled')
        # Close-to-tray retains an idle process; only terminate the known app path.
        ps(process_filter + ' | Stop-Process -Force -PassThru | Wait-Process -Timeout 30')
        try:
            run([str(release / 'setup.exe'), '/S'], timeout=180)
            version = ps(f'(Get-Item -LiteralPath {app_q}).VersionInfo.ProductVersion')
            if version != manifest['version'] or windows_binary_digest(app) != manifest['binaryHash']:
                raise RuntimeError('Installed Windows executable version/hash mismatch')
            ps(f'Start-Process -FilePath {app_q}')
        except Exception as install_error:
            if not first_install:
                try:
                    restore_windows_app(app, saved, previous_hashes, rollback, process_filter)
                    if was_running:
                        ps(f'Start-Process -FilePath {app_q}')
                except Exception as recovery_error:
                    raise RuntimeError('Windows update failed and rollback requires recovery: ' + str(recovery_error)) from install_error
            raise
    else:
        saved, staged = mac_app_update_paths(app, manifest['id'])
        if saved.exists() or staged.exists():
            raise RuntimeError('Rollback/staging app already exists; refusing overwrite')
        report('installing')
        run(['codesign', '--verify', '--deep', '--strict', str(release / (PRODUCT_IDENTITY['productName']+'.app'))])
        run(['ditto', str(release / (PRODUCT_IDENTITY['productName']+'.app')), str(staged)])
        # A staged bundle already exists; an interrupted job requires the installation recovery check.
        wait_idle(active, report, phase='installing')
        if not first_install:
            run(['osascript', '-e', f'tell application "{PRODUCT_IDENTITY["productName"]}" to quit'])
        deadline = time.monotonic() + (65 if owned_host else 30)
        while time.monotonic() < deadline:
            if not mac_app_running(app):
                break
            time.sleep(1)
        else:
            raise RuntimeError('App did not quit; installation canceled')
        if active() != 0:
            # Reopen the app that just quit and drop the staged bundle so a retry is not refused.
            shutil.rmtree(staged, ignore_errors=True)
            if not first_install:
                run(['open', '-a', str(app)])
            raise RuntimeError('A new turn started; app installation canceled')
        if not first_install:
            app.rename(saved)
        try:
            staged.rename(app)
            run(['codesign', '--verify', '--deep', '--strict', str(app)])
            with (app / 'Contents/Info.plist').open('rb') as f:
                if plistlib.load(f)['CFBundleShortVersionString'] != manifest['version']:
                    raise RuntimeError('Installed bundle version mismatch')
            if digest(app / 'Contents/MacOS' / PRODUCT_IDENTITY['binaryName']) != manifest['binaryHash']:
                raise RuntimeError('Installed Mac executable hash mismatch')
        except Exception:
            if app.exists():
                app.rename(staged)
            if not first_install:
                saved.rename(app)
                run(['open', '-a', str(app)])
            raise
        run(['open', '-a', str(app)])
    binary = app if windows else app / 'Contents/MacOS' / PRODUCT_IDENTITY['binaryName']
    identity = installed_identity(manifest, binary)
    write_json(rollback / APP_INSTALL_COMPLETED, {'id': manifest.get('id'), 'version': manifest['version']})
    report('installed', version=manifest['version'], **identity)

SECRET_FLAG = re.compile(r'key|token|secret|password|-encodedcommand', re.IGNORECASE)
SECRET_TEXT = re.compile(r'(Bearer\s+)\S+|("(?:secret|token|launchKey)"\s*:\s*)"[^"]*"|\b[a-f0-9]{32,}\b', re.IGNORECASE)

def redact(text):
    return SECRET_TEXT.sub(lambda m: (m.group(1) or m.group(2) or '') + '<redacted>', text)

def log_command_failure(error, tail=4000):
    """Stage log only (stderr is install-<component>.log): the job record shown to
    clients keeps its generic message. Values after secret-like flags, encoded
    PowerShell scripts, bearer tokens and long hex keys are redacted."""
    argv = [str(arg) for arg in (error.cmd if isinstance(error.cmd, (list, tuple)) else [error.cmd])]
    shown = ['<redacted>' if index and SECRET_FLAG.search(argv[index - 1]) else redact(arg)
             for index, arg in enumerate(argv)]
    print('Command failed: ' + ' '.join(shown), file=sys.stderr)
    print(f'returncode={getattr(error, "returncode", None)} timeout={getattr(error, "timeout", None)}',
          file=sys.stderr)
    for name in ('stderr', 'stdout'):
        value = getattr(error, name, None)
        if isinstance(value, bytes):
            value = value.decode('utf-8', 'replace')
        if value:
            print(f'{name} (last {tail} characters):\n' + redact(value)[-tail:], file=sys.stderr)
    sys.stderr.flush()

def main(launch_key=None):
    manifest_path = pathlib.Path(sys.argv[1]).resolve()
    release = manifest_path.parent
    manifest = read_json(manifest_path)
    package_identity(manifest)
    if not re.fullmatch(r'[a-f0-9]{16,20}-(local|release)(-\d+)?', manifest['id']) or not re.fullmatch(r'\d+\.\d+\.\d+', manifest['version']):
        raise ValueError('Invalid package id/version')
    component = sys.argv[2]
    if component not in ('host', 'app'):
        raise ValueError('Unknown install component')
    package_components(manifest, (component,))
    record = BASE / 'update-jobs' / (component + '.json')
    def report(state, **values):
        message = {'pid': os.getpid(), 'id': manifest['id'], 'state': state, 'time': time.time(), **values}
        if launch_key is not None:
            message['launchKey'] = launch_key
        write_json(record, message)
        print(json.dumps(message), flush=True)
    with lock(BASE / 'update-jobs' / (component + '.lock')):
        try:
            report('starting')
            (host_install if component == 'host' else app_install)(release, manifest, report)
            try:
                prune_superseded_rollbacks(release, component, manifest['id'])
                prune_superseded_runs(release)
            except Exception as prune_error:
                print('Could not prune superseded rollback data: ' + str(prune_error), file=sys.stderr)
        except Exception as error:
            if hasattr(error, 'cmd'):
                log_command_failure(error)
            # Never put auth state or arbitrary subprocess output in the job record.
            report('failed', errorType=type(error).__name__, error=str(error) if not hasattr(error, 'cmd') else 'Command failed; see local stage logs')
            raise SystemExit(1)

def wait_broker_launch(receipt, launch_key, seconds=15):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        try:
            state = read_json(receipt)
            if state.get('pid') == os.getpid() and state.get('launchKey') == launch_key and state.get('verified') is True:
                return
        except (OSError, ValueError):
            pass
        time.sleep(.05)
    raise RuntimeError('Updater broker launch was not verified; installation did not start')

if __name__ == '__main__':
    if len(sys.argv) in (5, 9) and sys.argv[3] == '--log':
        expected = pathlib.Path(sys.argv[1]).resolve().parent / ('install-' + sys.argv[2] + '.log')
        if sys.argv[2] not in ('host', 'app') or pathlib.Path(sys.argv[4]).resolve() != expected:
            raise ValueError('Invalid updater log target')
        # A broker cannot inherit the coordinator's redirected standard handles.
        # Own the log for the entire helper lifetime, including startup failures.
        with open(os.devnull, 'r') as source, expected.open('a', encoding='utf-8', buffering=1) as output:
            sys.stdin = source
            with contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
                try:
                    if len(sys.argv) == 9:
                        receipt = expected.parent / ('launch-' + sys.argv[2] + '.json')
                        if sys.argv[5] != '--broker-receipt' or pathlib.Path(sys.argv[6]).resolve() != receipt or sys.argv[7] != '--broker-key' or not re.fullmatch('[a-f0-9]{32}', sys.argv[8]):
                            raise ValueError('Invalid updater launch receipt')
                        wait_broker_launch(receipt, sys.argv[8])
                    main(sys.argv[8] if len(sys.argv) == 9 else None)
                except Exception:
                    traceback.print_exc()
                    raise SystemExit(1)
    elif len(sys.argv) == 3:
        main()
    else:
        raise ValueError('Invalid updater arguments')
