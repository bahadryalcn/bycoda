# Remote connection feedback decisions

## Quiet remote activity and short failures

Owner decision, 2026-11-28, after a "Changes from another device … deleted 1
conversation" notice on the Windows machine for a deletion made from the owner's
MacBook:

> no need to even show this error, I'm doing all of this myself anyway. While working
> on the remote server I need to see everything the same way, in sync, as if I were
> working here. (translated)

> errors should be silent; we can show long-lasting errors, but I don't want the ones
> that come and go instantly. (translated)

Completed remote activity from paired devices is not shown; only actions that could
not be completed leave a notice. Read failures that recover on their own (shared-queue
reads included) stay quiet through their grace window and appear only when they last.

## Devices reconnect without a visit to settings

Owner decision, 2026-12-25:

> I am mostly at home, but when I go out it must connect automatically over Tailscale,
> and it does not; I have to come back to these screens and try things. The screens are
> also very confusing. (translated)

A down machine is redialed whether or not it is in view; this replaces the earlier rule
that only a focused machine is redialed. Home and Tailscale routes are both set up by
default, an explicit off wins, and Devices & sharing says "Connected" only while it is.
