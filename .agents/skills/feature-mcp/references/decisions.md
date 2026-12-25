# MCP decision provenance

Historical intent only; this record grants no login/config/token/credential operation authority.

Owner quote, 2026-10-27, conversation `0567326f-aade-4baa-89f3-b44c6256ae9e`, preserved from the original feature-mcp entry:

> the MCP screens got pagination like this, but let it be infinite scroll; I think that gives a more compact design anyway, though this area may need rearranging. I think it is managed very badly (translated)

The retained interaction requirement is a continuous bounded list instead of numbered presentation paging. Discovery supplies a cached complete configured array; this decision does not require a backend cursor, repeat authentication/health checks, new provider scope or remote configuration authority.

Owner quote, 2026-12-02 (translated)

> In each project the same MCP can have only one connection. If one is also defined globally, the project's must override the global one, but both must be able to run through the Hub.

Resolve connection precedence from the server's launch or endpoint identity.
Keep the global connection available in other projects and keep different accounts
isolated.

Owner quote, 2026-12-02 (translated)

> Do everything flawlessly and in its best form, set it up with the best architecture; you may rearrange the UIs too.

Interpretation, not the owner's words: the Hub serves every connection it can reach
itself, so credentials stay on the Host, and leaves the rest with the provider. Sessions
share a stdio process only where the owner chose it or the server is known to keep no
state; the owner sets this per connection.

## On-demand loading and sharing (2026-12-02)

> Hepsi gerektiğinde

> temkinli kalsın

Implementation interpretation. Default to on-demand loading and keep the owner's
per-connection startup pin. Automatic sharing requires verified implementation
identity and statelessness. Provider declarations supply neither proof, so
automatic stdio launches are session-local.

## Chat tool cards (2026-12-03)

The owner asked for interactive tool cards that open a message when clicked.

Render the Hub tool's MCP App in desktop chat when it declares a self-contained
view. A proposed message needs confirmation in the owning conversation. Dismissing
the offer leaves the conversation and the current composer draft intact.

## Sessions start a sign-in (2026-12-03)

> session direk bunları yapabilmesi gerekiyor beni sign in e yönlendirebilmesi gerekiyor

A session may open the provider's sign-in page for the owner. The owner's browser
consent stays the approval: the session never receives the address or a credential,
and the login is saved for the session's project.

## Hub parity across providers (2026-12-09)

Owner request, 2026-12-09 (translated):

> Let's do these [MCP Apps: tools/call, resources/read, updateModelContext, fullscreen and
> mobile rendering; an OAuth authorization server for external clients instead of manual
> tokens, so remote connection becomes possible]. I also want to support all providers.
> In permissions the user can choose these 4 options [Supervised, Auto-accept edits, Auto,
> Full access]; it has to be adjusted to them. If the provider supplies this information,
> we can ask for approval according to what it supplies. Full access: no approval at all.
> Fix and improve all of our weak points too. Split the code if it is too long.

Interpretation, not the owner's words: advisor decisions adopted for this request that
change lasting contracts.

- Auto: no inference that a provider "already reviewed" a call. A static verified-reviewer
  table, keyed by provider and the mode its process was launched with, lists only providers
  whose reviewer is shown to see MCP calls (Claude in Auto). Codex `auto_review` and Grok
  `autoMode` stay unlisted until shown. There is no Host decision-model reviewer; every
  other Auto call asks the owner, remembered per conversation and tool.
- Annotation trust and pinning: read hints count only for owner-level sources (Hub-managed
  or user-level provider files). A connection a repository file declares asks until the
  owner approves. A tool's first classification is pinned per session, so a flip to read
  keeps asking. Read-tool arguments can still carry data out.
- Single prompt: the Host policy is the one prompt. Providers allow a Host-gated call
  natively only by the launch's recorded wired servers, never by name shape, and fail
  closed to their own prompt. Plan mode keeps denying non-read calls before the Host.
- Consent by match code: the owner enters the code the browser page shows on a desktop
  or phone. Owners see a consent only once that page shows the code; consents expire after two
  minutes, are rate-limited and default to deny; the first decision wins. Tokens are
  opaque, hashed and bound to their resource, and never valid on `/rpc`, `/mcp/ext` or
  WebSocket. The issuer comes from the configured origin, never from request headers.
- Remote access is off by default and OAuth-only: only the tunnel ingress whose `Host`
  equals the configured public origin is admitted. The desktop TLS listener shares that
  ingress by design. Manual tokens and `/mcp/ext` stay local.
- Device sign-in: one Host record; an atomic claim closes it on other devices. A desktop
  uses the existing loopback relay, a phone pastes the callback address (an https Host
  callback is deferred), and the Host browser opens only when the Host's own desktop is
  in use.
- Delegated children get their parent's wired servers intersected with the crew
  allowlist. Advisors and chat-only children call read tools only. Children never sign in
  or change connections. Their approvals name the child and never inherit the parent's
  remembered approvals, and a child's mode never exceeds its parent's.

## The owner classifies silent tools (2026-12-23)

The owner was told that DeepWiki stays closed on read-only connections because it declares
nothing, with a "trust this server" setting as the possible fix, and answered (translated):
"let's handle these too".

- The choice is per tool, not per server: a tool the server adds later is not covered.
- It only fills in a missing hint. A server's own `readOnlyHint` or `destructiveHint` wins,
  and a connection only a repository file declares cannot be classified.
- Only the owner RPC changes it. No conversation action or external grant can.
- A new command or address drops the list, because the owner spoke about the old server.

## One product and one tool: ByWire (2026-12-25)

> I think these should be one; ByFuse can actually manage all the MCP work, it has not become a separate product yet, but we could remove this confusion and find a better name (translated)

> let's make it bywire (translated)

- MCP Hub and ByFuse are one product named ByWire, with one agent tool, `bywire`, one
  endpoint, `/mcp/bywire`, and one stdio command, `bywire-mcp`. The old names have no alias.
- `conversation_tools_search`, `_describe` and `_call` serve bycoda's own actions. They
  never list or call an MCP server, so an agent has one route to choose, not two.
- Interpretation, not the owner's words: delegated children get `bywire` within the limits
  they already had, and services connected in Settings > Integrations stay with the parent
  because their reads use the owner's accounts.
