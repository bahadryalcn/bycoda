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

> böyle bir kart çıkarttı mesela another coding tool […] tıklayınca böyle mesaj çıkarttı bunları bizimde yapabilmemiz gerekiyor.

Render the Hub tool's MCP App in desktop chat when it declares a self-contained
view. A proposed message needs confirmation in the owning conversation. Dismissing
the offer leaves the conversation and the current composer draft intact.

## Sessions start a sign-in (2026-12-03)

> session direk bunları yapabilmesi gerekiyor beni sign in e yönlendirebilmesi gerekiyor

A session may open the provider's sign-in page for the owner. The owner's browser
consent stays the approval: the session never receives the address or a credential,
and the login is saved for the session's project.
