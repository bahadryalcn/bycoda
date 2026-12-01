# Session recovery decision provenance

Historical owner input, not authorization for a later task.

- 2026-11-02, owner session on the Recovered work ("Kurtarilacak calismalar")
  screenshot (21 entries in the rail, 11 listed, 0 needing attention):

  > if the app closed while a session was running, it should have shown up (in the list) (translated)

  Consequence: only chats that were running when the app closed enter recovery;
  open idle/finished chats do not, and the count shows interrupted work still to
  look at.

- 2026-11-23, owner feedback on the file recovery panel.

  > It doesn't delete the actual record, right? I only mean it should stop showing here. (Translated)

  Keep the recovery record and hide only the selected copy in the file recovery list.

- 2026-12-01, owner request about sleeping tabs.

  > Uyku durumundaki sekmeler, dışarıdan gönderilen mesajları alabilmeli.

  Voice work and CI repairs for started chats without a pane, and every automatic
  Resume at reset (also with an open pane), use
  `src/app/workspace/control/messageWithoutPane.ts`. A message that may have been sent
  keeps its request id. Each new request has its own `occasion`, also with the same
  text; only a retry uses it again. Only these messages may reach connected computers.
  Only resumes that the app sends by itself are `automatic`, never what the owner starts.
  They are sent only for the Host's exact limit and a certain reset time, after the
  owner's own message, and clear the limit only once the Host accepted them. Their
  retries are limited.
  Stop without a pane (`control/stopWithoutPane.ts`) stops only the run the app
  showed, never a newer one, and says why when it fails.
