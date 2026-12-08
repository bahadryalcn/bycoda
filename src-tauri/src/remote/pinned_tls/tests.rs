use super::*;

fn cert(encoded: &str) -> CertificateDer<'static> {
    STANDARD.decode(encoded).unwrap().into()
}

// Test CA and signed P-256 leaf with IP SAN 192.168.1.40 and DNS SAN host.test.
const CA: &str = concat!(
    "MIIBNjCB3aADAgECAgEBMAoGCCqGSM49BAMCMBkxFzAVBgNVBAMMDkJ5Y29kYSBUZXN0IENBMB4X",
    "DTI0MDEwMTAwMDAwMFoXDTM0MDEwMTAwMDAwMFowGTEXMBUGA1UEAwwOQnljb2RhIFRlc3QgQ0Ew",
    "WTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAAQfn8kKKQdcYqurDYGWvz+GfxMP6wWyPTA4qYGHubG9",
    "lFLRN0VTHMQXdZ37l58sJ9c1KyTf1up2NlnuBoinDgzFoxYwFDASBgNVHRMBAf8ECDAGAQH/AgEA",
    "MAoGCCqGSM49BAMCA0gAMEUCIQCb+oIaEfsEFmyKRmRdlOVYwBlwivKT1dJmV/vwCiKU7gIgN3dx",
    "R/9z7Y6UEB79uCQBBWKTCAQi0ptcocPdoYoPS2Q=",
);
const LEAF: &str = concat!(
    "MIIBYzCCAQqgAwIBAgIBAjAKBggqhkjOPQQDAjAZMRcwFQYDVQQDDA5CeWNvZGEgVGVzdCBDQTAe",
    "Fw0yNDAxMDEwMDAwMDBaFw0zNDAxMDEwMDAwMDBaMBsxGTAXBgNVBAMMEEJ5Y29kYSBUZXN0IEhv",
    "c3QwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAAT65xTKkVTRHPscwz9icFi+XqkiSREn9VHdYD+0",
    "Hfz9BlNE1ZbxPWKWiYsI+HARaU+YSdMJLjYl6PbMwaQFCDK7o0EwPzAMBgNVHRMBAf8EAjAAMBoG",
    "A1UdEQQTMBGHBMCoASiCCWhvc3QudGVzdDATBgNVHSUEDDAKBggrBgEFBQcDATAKBggqhkjOPQQD",
    "AgNHADBEAiBSrzi0+uIwsOAvd02BRLSqqKTQdacVRVKcE2+bufXvswIgZqLCRltRD3tR+doMll1H",
    "F6qOR50ZidH4hRQN40xzPy4=",
);

#[test]
fn parses_only_padded_standard_sha256_pins() {
    let digest = [255; 32];
    let encoded = STANDARD.encode(digest);
    assert_eq!(parse_ca_pin(&format!("sha256/{encoded}")).unwrap(), digest);
    for pin in [
        "sha256/".into(),
        "sha256/%%%".into(),
        format!("sha1/{encoded}"),
        format!("sha256/{}", STANDARD.encode([0; 31])),
        format!("sha256/{}", STANDARD.encode([0; 33])),
        format!("sha256/{}", encoded.trim_end_matches('=')),
        format!("sha256/{}", encoded.replace('/', "_")),
    ] {
        assert!(parse_ca_pin(&pin).is_err(), "{pin}");
    }
}

#[test]
fn verifies_pinned_chain_signature_time_and_ip_or_dns_san() {
    let ca = cert(CA);
    let leaf = cert(LEAF);
    let chain = [ca.clone()];
    let pin = Sha256::digest(ca.as_ref()).into();
    let verifier = PinnedCaVerifier { expected_pin: pin };
    let now = UnixTime::since_unix_epoch(Duration::from_secs(1_780_000_000));
    let ip = ServerName::try_from("192.168.1.40").unwrap();
    let other_ip = ServerName::try_from("192.168.1.41").unwrap();
    let dns = ServerName::try_from("host.test").unwrap();
    assert!(verifier
        .verify_server_cert(&leaf, &chain, &ip, &[], now)
        .is_ok());
    assert!(verifier
        .verify_server_cert(&leaf, &chain, &dns, &[], now)
        .is_ok());
    assert!(verifier
        .verify_server_cert(&leaf, &chain, &other_ip, &[], now)
        .is_err());
    assert!(matches!(
        PinnedCaVerifier {
            expected_pin: [0; 32]
        }
        .verify_server_cert(&leaf, &chain, &ip, &[], now),
        Err(Error::InvalidCertificate(CertificateError::UnknownIssuer))
    ));
    assert!(matches!(
        verifier.verify_server_cert(&leaf, &[], &ip, &[], now),
        Err(Error::InvalidCertificate(CertificateError::UnknownIssuer))
    ));
    let expired = UnixTime::since_unix_epoch(Duration::from_secs(2_100_000_000));
    assert!(verifier
        .verify_server_cert(&leaf, &chain, &ip, &[], expired)
        .is_err());
    let mut corrupt = leaf.as_ref().to_vec();
    *corrupt.last_mut().unwrap() ^= 1;
    assert!(verifier
        .verify_server_cert(&corrupt.into(), &chain, &ip, &[], now)
        .is_err());
}
