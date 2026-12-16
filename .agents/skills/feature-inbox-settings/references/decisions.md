# Decisions

## Provider tabs (2026-12-16)

Owner: "entegrasyonları tablar ile yöneteilm tasarımlarınıda düzeltelim lütfen"

Keep every enabled provider visible in the tab strip. A search selects its panel. Render one editor at a time and preserve visited forms. This supersedes the disclosure layout below.

## Services shows every service at once (2026-12-01)

Owner: "Services ekranı: Çok kötü, yalnızca GitHub varmış gibi anlaşılıyor. Diğer servisler açılır listede kalıyor. Bütün servislerin kolayca görülüp yönetilebildiği daha iyi bir düzen kur."

The picker is gone. Each service is a `Disclosure variant="card"` row with icon, name, account, a connection badge and one action (Connect, Manage or Retry). A row opens its own settings in place; opened rows stay mounted so drafts survive. Rows read status through `useServiceSummaries`; a failed read shows "Check failed" and never reads as "Not connected".
