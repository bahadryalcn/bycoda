# Project group privacy

## Start in privacy mode

Enable **Settings > Privacy and security > Start in privacy mode**
to open new app windows with a privacy screen. The option is off by default and
applies on the next launch; changing it does not conceal an existing workspace.
If a choice applies only in this window because saving failed, its warning and
**Retry** remain visible when you return to Settings. Email masking follows the
same rule. A successful save is required for the next launch to use the new choice.
The workspace and draft recovery notices stay unmounted until **Show workspace**
is selected. Quick composer and Git popup windows use the same screen.

If a lock password exists, continuing requires that password and uses the same
wrong-password cooldown as group locks. Cancel and Escape keep the screen closed.
**Forgot the password?** opens the existing explicit password-reset flow. Without
a password, continuing immediately reveals the workspace. Leaving this screen
does not unlock protected groups or reveal hidden groups, and does not disable
the next-launch preference. Every new window requires its own continuation.

This is a visibility screen, not encryption or an incognito session: saved
history remains intact and host work is not stopped by the screen.

## Hide and restore groups

Right-click a project group and choose **Hide group**. This removes its header,
projects, pinned shortcuts and activity from the app's visible project lists.
Search, task views and notification text use the same project visibility filter.
An open hidden project switches to a visible project or an empty session; its
sessions and running work are preserved.

To restore a group, open **Settings → Privacy and security → Hidden groups**, or click
the eye icon beside Settings. The icon is always available and has no hidden
group count. Settings remains the recovery path if the icon is overlooked.

- **Show temporarily** reveals one group until the app restarts or all groups
  are locked. **Hide again** conceals it immediately.
- **Make visible** removes that group's saved hiding preference.
- If a lock password is set, group names and restoration controls require that
  password. Restoring one group never unlocks other groups, even with the
  unlock-all option enabled.

Hidden preferences persist across restarts and sync to your other computers.
Other windows follow visibility changes; temporary visibility is not saved to
disk and does not sync. A hidden or locked group and its projects stay on this
computer until the Host has accepted the protection, so a Host that is too old
to store hiding does not receive them. When that takes longer than one round,
the computer's sync line says that some changes wait.

A project is protected while anything known about it is hidden or locked: the
group it is filed in, every workspace it belongs to on any of your computers, and
the groups those workspaces are nested in. This also covers the folder's other
names, such as the target of a symlink or its path before a rename. If two
computers keep one workspace in different folders, hiding it, or a group that
holds it on either computer, hides both folders everywhere. The projects show
again once the last of these protections is gone.
Hiding does not change group membership, delete data or stop agents. Password
recovery keeps hidden preferences; groups can then be restored from Settings.
This controls app visibility and does not encrypt files or transcripts on disk.

## Unavailable privacy settings

Unreadable or corrupt saved protection is not treated as a new installation.
The workspace and group names stay concealed; **Retry** only reads saved state.
It does not reset a password, overwrite damaged data, grant access or unlock groups.
After a successful read, leaving the privacy screen still requires **Show workspace**
and any existing password. Only an absent settings record enables first-use setup.

## System permissions

**Settings > Permissions > This computer** shows the desktop app's local OS
permissions. Each row shows the current status, including **Status unavailable**
when the OS does not report it. The help icon beside **This computer** explains
which permissions the OS does not require and how Windows elevation affects
desktop control. **Allow** requests OS access. **Review access** opens the setup
guide, and **Open settings** opens the OS pane. **Check again** rereads status.
Policy restrictions may need an administrator. App and helper permissions are
reported separately.

On macOS, **Reveal bycoda in Finder** reveals the app. Drag the app from Finder
into the system permission list; the helper button itself is not a draggable app.
