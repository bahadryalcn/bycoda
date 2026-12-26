use base64::{engine::general_purpose::STANDARD, Engine};
use rustls::{
    client::{
        danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier},
        WebPkiServerVerifier,
    },
    crypto::{ring::default_provider, verify_tls12_signature, verify_tls13_signature},
    CertificateError, ClientConfig, DigitallySignedStruct, Error, RootCertStore, SignatureScheme,
};
use rustls_pki_types::{CertificateDer, ServerName, UnixTime};
use sha2::{Digest, Sha256};
use std::{sync::Arc, time::Duration};

#[derive(Debug)]
struct PinnedCaVerifier {
    expected_pin: [u8; 32],
}

impl ServerCertVerifier for PinnedCaVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        intermediates: &[CertificateDer<'_>],
        server_name: &ServerName<'_>,
        ocsp: &[u8],
        now: UnixTime,
    ) -> Result<ServerCertVerified, Error> {
        let anchor = std::iter::once(end_entity)
            .chain(intermediates)
            .find(|cert| {
                let digest = Sha256::digest(cert.as_ref());
                digest
                    .iter()
                    .zip(self.expected_pin)
                    .fold(0, |difference, (a, b)| difference | (a ^ b))
                    == 0
            })
            .ok_or(Error::InvalidCertificate(CertificateError::UnknownIssuer))?;
        let mut roots = RootCertStore::empty();
        roots.add(anchor.clone())?;
        let verifier = WebPkiServerVerifier::builder_with_provider(
            Arc::new(roots),
            Arc::new(default_provider()),
        )
        .build()
        .map_err(|_| Error::InvalidCertificate(CertificateError::UnknownIssuer))?;
        verifier.verify_server_cert(end_entity, intermediates, server_name, ocsp, now)
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        signature: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, Error> {
        verify_tls12_signature(
            message,
            cert,
            signature,
            &default_provider().signature_verification_algorithms,
        )
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        signature: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, Error> {
        verify_tls13_signature(
            message,
            cert,
            signature,
            &default_provider().signature_verification_algorithms,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        default_provider()
            .signature_verification_algorithms
            .supported_schemes()
    }
}

pub(crate) fn parse_ca_pin(pin: &str) -> Result<[u8; 32], String> {
    const INVALID: &str = "Invalid Host CA pin (expected sha256/<base64>)";
    let encoded = pin.strip_prefix("sha256/").ok_or(INVALID)?;
    if encoded.len() != 44 {
        return Err(INVALID.into());
    }
    STANDARD
        .decode(encoded)
        .map_err(|_| INVALID)?
        .try_into()
        .map_err(|_| INVALID.into())
}

pub(crate) fn client_config(ca_pin: &str) -> Result<Arc<ClientConfig>, String> {
    let expected_pin = parse_ca_pin(ca_pin)?;
    Ok(Arc::new(
        ClientConfig::builder_with_provider(Arc::new(default_provider()))
            .with_safe_default_protocol_versions()
            .map_err(|_| "Pinned TLS configuration is unavailable")?
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(PinnedCaVerifier { expected_pin }))
            .with_no_client_auth(),
    ))
}

pub(crate) fn ureq_agent(ca_pin: Option<&str>, timeout: Duration) -> Result<ureq::Agent, String> {
    let mut builder = ureq::AgentBuilder::new()
        .redirects(0)
        .max_idle_connections(32)
        .max_idle_connections_per_host(4)
        .timeout_connect(timeout.min(Duration::from_secs(5)))
        .timeout(timeout);
    if let Some(pin) = ca_pin {
        builder = builder.tls_config(client_config(pin)?);
    }
    Ok(builder.build())
}

/// Accepts any certificate: the Host's is not known yet. Only `nearby` uses it, for one message
/// without secrets; the answer names the pin every later message is checked against.
#[derive(Debug)]
struct FirstContactVerifier;

impl ServerCertVerifier for FirstContactVerifier {
    fn verify_server_cert(
        &self,
        _end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, Error> {
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        signature: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, Error> {
        verify_tls12_signature(
            message,
            cert,
            signature,
            &default_provider().signature_verification_algorithms,
        )
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        signature: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, Error> {
        verify_tls13_signature(
            message,
            cert,
            signature,
            &default_provider().signature_verification_algorithms,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        default_provider()
            .signature_verification_algorithms
            .supported_schemes()
    }
}

pub(super) fn first_contact_agent(timeout: Duration) -> Result<ureq::Agent, String> {
    let config = ClientConfig::builder_with_provider(Arc::new(default_provider()))
        .with_safe_default_protocol_versions()
        .map_err(|_| "TLS configuration is unavailable")?
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(FirstContactVerifier))
        .with_no_client_auth();
    Ok(ureq::AgentBuilder::new()
        .redirects(0)
        .timeout_connect(timeout.min(Duration::from_secs(5)))
        .timeout(timeout)
        .tls_config(Arc::new(config))
        .build())
}

pub(crate) fn ws_connector(
    ca_pin: Option<&str>,
) -> Result<Option<tokio_tungstenite::Connector>, String> {
    ca_pin
        .map(|pin| client_config(pin).map(tokio_tungstenite::Connector::Rustls))
        .transpose()
}

#[cfg(test)]
mod tests;
