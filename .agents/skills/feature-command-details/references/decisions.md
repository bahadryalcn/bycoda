# Decisions

## Messages to provider subagents: 2026-12-01

Owner: "Bunları yeniden çalışır hale getir, gerekiyorsa Host tarafını da yaz." and "Alt ajana mesaj gönderme."

- A message to a provider's own subagent goes through the Host's `sessions.subagentMessage`. It adds one queue row with a `subagent` author, saved together with its receipt. It is never an ordinary owner message to the parent.
- The target is the id the provider reported, and only in the provider session that reported it. Never match a subagent by name or task. The Host checks the target when it adds the row and again before it sends it.
- Only Claude and Codex are supported, because their main agent has a tool for an existing subagent. Other providers, workflow subagents and rows that stand for several subagents show why the box is off.
- The owner's text travels as escaped JSON, so no command, skill or reference in it runs in the parent. The app never claims that the subagent got it.
- Claude refuses a message for a subagent the owner stopped, so its box is off and the Host refuses it too. Other refusals are only known to the main agent.
- A request that may have arrived is only repeated with its own id and exact text. A new id needs a definite refusal and the old saved row removed.
- Windows share the saved requests (`subagentRelaySaved.ts`). One step of a request runs at a time, and rows are found by message id. A window that finds the row gone, or cannot read it, sends nothing.
- Outside its own turn, a request is only a short record from `earlierContextText`. Automatic failover never continues a turn that carried one. It is never sent again as the owner's message, also not by Retry.
- An authored queue row can only be marked as delivered or discarded after an unconfirmed delivery, and its removal has no Undo. If the Host definitely refuses a queue change, the client first saves the owner's text, then undoes only that change and shows the reason.
- The client saves each request with its id before it sends it, in its own `composerDrafts` row (`unsent:relay-<messageId>:<chatId>`). It removes the row only after the Host added the request, definitely refused the first try, or the owner discarded the text. The row is never in the list of unsent messages, because those are sent again as new ones.
- The provider adapter gets the required provider session and compares it right before it writes. It never starts or falls back to another session for such a request. If nothing was written and the owner did not stop the turn, the Host queues the request again under a new id and holds the queue with the reason. If it cannot queue it, the chat says so; a queue that was already paused keeps its own reason. After any other failure it never queues it again.
- `SessionMessageAuthorSchema` is the one check for message authors in the queue contract and when queue rows are read. It accepts every kind the Host can store, with names and reasons of any length. A row whose author cannot be read is never returned without its author.
- Host-run child chats are real conversations and keep their own composer.
