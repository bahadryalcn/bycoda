# Messaging decision provenance

Historical owner statements explain design intent; they do not authorize operations or override current owner instructions.

## Separate Mail and Slack sources, decoded content

Owner decision, 2026-12-01: "Inbox'taki Messages: E-posta ve Slack birlikte görünüyor. Mail ve Slack olarak ayır. İçerikleri de yanlış gösteriliyor. [...] Listede ve mesajın içinde içerikler düzgün görünmeli."

- Each messaging service is its own Inbox source. Mail and Slack never share a list, search, filter or selection.
- The list and the open message both show decoded content. Decoding belongs to the native parsers, including for partially fetched mail; the UI does not clean up text.
