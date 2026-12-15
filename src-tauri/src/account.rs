//! The optional bycoda account (desktop side). By default, sign-in runs in the system browser
//! with PKCE over a loopback redirect against the Clerk OAuth application. Opt-in builds may
//! instead configure a product-specific Supabase Auth (GoTrue `/auth/v1`) provider using browser
//! OAuth PKCE (Google, Apple, GitHub) over a fixed allowlisted loopback callback, email OTP, or
//! email/password without wildcard redirects. Rust owns the refresh token (OS credential store
//! only, scoped per provider/environment/issuer) and hands the UI a short-lived access token.
//! The app works fully signed out; nothing here is required for local use.
pub(crate) mod commands;
mod config;
pub(crate) mod device;
mod error;
mod flow;
mod keychain;
mod session;
mod supabase;
mod tokens;

#[cfg(test)]
mod config_tests;
#[cfg(test)]
mod device_tests;
#[cfg(test)]
mod flow_tests;
#[cfg(test)]
mod session_tests;
#[cfg(test)]
mod supabase_tests;
#[cfg(test)]
mod tokens_tests;
