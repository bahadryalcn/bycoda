# Messaging decision provenance

Historical owner statements explain design intent; they do not authorize operations or override current owner instructions.

## Separate Mail and Slack sources, decoded content

Owner decision, 2026-12-01: "Inbox'taki Messages: E-posta ve Slack birlikte görünüyor. Mail ve Slack olarak ayır. İçerikleri de yanlış gösteriliyor. [...] Listede ve mesajın içinde içerikler düzgün görünmeli."

- Each messaging service is its own Inbox source. Mail and Slack never share a list, search, filter or selection.
- The list and the open message both show decoded content. Decoding belongs to the native parsers, including for partially fetched mail; the UI does not clean up text.

## Mailbox scope, formatted mail and compose

Owner decision, 2026-12-05: “birden fazla maili aynı anda ve tek tek görüp yönetebilmek istiyorum. […] Mesaj atarkenki yerde text editor yok eklenti ekliyemiyorum resim vs ekliyemiyorum”.

- Mail has a combined list and an individual scope for each connected mailbox.
- Mail projects formatted MIME content with a plain-text fallback. Embedded raster images can appear locally without contacting the sender.
- New mail and replies support formatting, file attachments and embedded images. Explicit send uses the selected account's SMTP connection.
