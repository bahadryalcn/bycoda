use super::*;

/// An address learned from another source can now belong to a different computer; such a
/// Host is never saved under the found computer's name.
fn check_expected_host(expected: Option<&str>, environment_id: &str) -> Result<(), String> {
    match expected {
        Some(expected) if expected != environment_id => {
            Err("This address belongs to a different computer".into())
        }
        _ => Ok(()),
    }
}

/// The key of the credential this computer already holds for the Host it is pairing with over
/// SSH: the saved entry of the found account computer, else one on the same SSH address. The
/// Host only retires a credential of its own bound to that key, so an entry whose address now
/// answers as another Host names nothing there.
fn earlier_seed(
    machines: &[StoredMachine],
    target: &SshTarget,
    expected_environment_id: Option<&str>,
) -> Option<device_proof::Seed> {
    let same_address = |machine: &StoredMachine| {
        machine.ssh.as_ref().is_some_and(|ssh| {
            ssh.port == target.port
                && std::iter::once(&ssh.target)
                    .chain(ssh.alternate.iter())
                    .any(|address| address.eq_ignore_ascii_case(&target.target))
        })
    };
    let expected = |machine: &StoredMachine| {
        expected_environment_id.is_some_and(|id| machine.environment_id == id)
    };
    machines
        .iter()
        .filter(|machine| expected(machine))
        .chain(machines.iter().filter(|machine| same_address(machine)))
        .find_map(proof_binding::replaceable_seed)
}

pub(super) fn start_ssh_job(
    app: AppHandle,
    target: SshTarget,
    name: String,
    existing: Option<StoredMachine>,
    upgrade: bool,
    // A found account computer: the Host on this address must be that computer.
    expected_environment_id: Option<String>,
) -> Result<String, String> {
    let adding = existing.is_none();
    let named = !name.trim().is_empty();
    let job = Job::new();
    job.flow(if adding {
        "add"
    } else if upgrade {
        "update"
    } else {
        "reconnect"
    });
    let id = job.view().id;
    {
        let state = app.state::<RemoteConnections>();
        let mut jobs = state
            .jobs
            .lock()
            .map_err(|_| "Connection setup is unavailable")?;
        if jobs.values().any(|job| !job.view().done) {
            return Err(
                "Another SSH connection is being set up. Finish or cancel it first.".into(),
            );
        }
        jobs.retain(|_, job| !job.view().done);
        jobs.insert(id.clone(), job.clone());
    }
    std::thread::spawn(move || {
        let prepared = (|| -> Result<(StoredMachine, Tunnel), String> {
            let askpass = job.askpass()?;
            let mut target = target;
            // Signs the first requests of a credential that is issued here and not saved yet.
            let mut signing = None;
            let mut machine = if let Some(mut existing) = existing {
                if upgrade {
                    let (platform, dial) = remote_ssh::detect_platform(&target, &job, &askpass)?;
                    job.step("update", "Updating bycoda Host on the machine…");
                    let output = remote_ssh::run_script(
                        &dial,
                        platform,
                        remote_ssh::upgrade_script(platform, target.remote_port),
                        &job,
                        &askpass,
                    )?;
                    let info: Value = serde_json::from_str(output.lines().last().unwrap_or(""))
                        .map_err(|_| "Host update returned an invalid response")?;
                    if info["enabledBackgroundService"] == true {
                        job.background_service_enabled();
                    }
                    target.remote_port = info
                        .get("port")
                        .and_then(Value::as_u64)
                        .and_then(|v| u16::try_from(v).ok())
                        .filter(|p| *p > 0)
                        .ok_or("Host did not report a valid port")?;
                    existing.ssh = Some(target.clone());
                } else {
                    job.step("open", "Reconnecting to the machine…");
                }
                existing
            } else {
                let (platform, dial) = remote_ssh::detect_platform(&target, &job, &askpass)?;
                job.step("install", "Installing or starting bycoda Host…");
                let output = remote_ssh::run_script(
                    &dial,
                    platform,
                    remote_ssh::bootstrap_script(platform),
                    &job,
                    &askpass,
                )?;
                let info: Value = serde_json::from_str(output.lines().last().unwrap_or(""))
                    .map_err(|_| "Host setup returned an invalid response")?;
                if info["enabledBackgroundService"] == true {
                    job.background_service_enabled();
                }
                target.remote_port = info
                    .get("port")
                    .and_then(Value::as_u64)
                    .and_then(|v| u16::try_from(v).ok())
                    .filter(|p| *p > 0)
                    .ok_or("Host did not report a valid port")?;
                job.step("pair", "Pairing this desktop with the host…");
                let seed = device_proof::generate_seed()?;
                let replaces_key = {
                    let state = app.state::<RemoteConnections>();
                    let _guard = state
                        .store
                        .lock()
                        .map_err(|_| "Connection store is locked")?;
                    earlier_seed(
                        &read_shared(&store_path(&app)?)?,
                        &target,
                        expected_environment_id.as_deref(),
                    )
                    .map(|seed| device_proof::public_x(&seed))
                    .transpose()?
                };
                let pair = remote_ssh::run_script(
                    &dial,
                    platform,
                    remote_ssh::pairing_script(
                        platform,
                        &remote_ssh::device_name(),
                        &device_proof::public_x(&seed)?,
                        replaces_key.as_deref(),
                    ),
                    &job,
                    &askpass,
                )?;
                let pair: Value = serde_json::from_str(pair.lines().last().unwrap_or(""))
                    .map_err(|_| "Host pairing returned an invalid response")?;
                let token = pair
                    .get("token")
                    .and_then(Value::as_str)
                    .filter(|s| {
                        s.len() == 43
                            && s.bytes()
                                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
                    })
                    .ok_or("Host returned an invalid device credential")?
                    .to_string();
                let environment_id = pair
                    .get("environmentId")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .ok_or("Host identity is missing")?
                    .to_string();
                check_expected_host(expected_environment_id.as_deref(), &environment_id)?;
                let key = PairingKey::new(seed, &environment_id);
                signing = Some(key.sign_for(&token));
                StoredMachine {
                    id: uuid::Uuid::new_v4().to_string(),
                    name,
                    endpoint: format!("ssh://{}", target.target),
                    environment_id,
                    token,
                    ssh: Some(target.clone()),
                    local_host: false,
                    proof_seed: Some(key.encoded_seed()),
                    tls_ca_pin: None,
                }
            };
            job.step("open", "Opening the secure connection…");
            let connect = |target: &SshTarget| -> Result<(Tunnel, Value), String> {
                let tunnel = Tunnel::start(target, Some(&job), Some(&askpass))?;
                let descriptor = rpc(
                    &format!("http://127.0.0.1:{}", tunnel.port),
                    &machine.token,
                    Some(&machine.environment_id),
                    "environment.describe",
                    json!({}),
                )
                // A server with `AllowTcpForwarding no` closes the forward and keeps ssh
                // running; its stderr, not the RPC error, names the reason.
                .map_err(|error| tunnel.forwarding_refusal().map_or(error, str::to_owned))?;
                Ok((tunnel, descriptor))
            };
            let (tunnel, descriptor) = match connect(&target) {
                Ok(connected) => connected,
                // A reconnect to a host that now listens elsewhere (it was
                // reinstalled or updated): ask it over SSH and retry once.
                Err(error) if !adding && !upgrade && port_may_have_moved(&error) => {
                    job.step("open", "Looking for the host on the machine…");
                    let (platform, dial) = remote_ssh::detect_platform(&target, &job, &askpass)?;
                    let output = remote_ssh::run_script(
                        &dial,
                        platform,
                        remote_ssh::connection_info_script(platform),
                        &job,
                        &askpass,
                    )
                    .map_err(|_| error.clone())?;
                    match reported_port(&output) {
                        Some(port) if port != target.remote_port => {
                            target.remote_port = port;
                            machine.ssh = Some(target.clone());
                            job.step("open", "Opening the secure connection…");
                            connect(&target)?
                        }
                        _ => return Err(error),
                    }
                }
                Err(error) => return Err(error),
            };
            if let Some(message) = crate::remote::protocol::protocol_mismatch(&descriptor) {
                return Err(message.into());
            }
            if descriptor.get("environmentId").and_then(Value::as_str)
                != Some(&machine.environment_id)
            {
                return Err(
                    "Host identity changed: this address now answers as a different host, usually after it was reinstalled. Add the machine again with the same address; it replaces this connection."
                        .into(),
                );
            }
            if upgrade {
                let capabilities = descriptor.get("capabilities").and_then(Value::as_array);
                let supports = |name: &str| {
                    capabilities.is_some_and(|entries| {
                        entries.iter().any(|entry| entry.as_str() == Some(name))
                    })
                };
                if !supports("git.index")
                    || !supports("files.list")
                    || !supports("files.create")
                    || !supports("files.searchContent")
                {
                    return Err("The installed host package still lacks Explorer and Changes. Install a newer bycoda release with updated host packages.".into());
                }
            }
            if machine.name.trim().is_empty() {
                machine.name = descriptor
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or(&target.target)
                    .chars()
                    .take(100)
                    .collect();
            }
            drop(signing);
            Ok((machine, tunnel))
        })();
        job.complete(|| {
            let (mut machine, mut tunnel) = prepared?;
            let state = app.state::<RemoteConnections>();
            // Old tunnels leave the registry under the store lock; ending their
            // ssh can wait seconds, so they are dropped after it is released.
            // Declared before the guard so every early return drops them after it.
            let mut retired = Vec::new();
            let _guard = state
                .store
                .lock()
                .map_err(|_| "Connection store is locked")?;
            let path = store_path(&app)?;
            let mut machines = read(&path)?;
            let mut kept = None;
            if let Some(old) = machines
                .iter()
                .find(|m| m.environment_id == machine.environment_id)
            {
                kept = Some(merge_known_machine(&mut machine, old, adding, named));
                if let Some(ssh) = &machine.ssh {
                    tunnel.retarget(ssh.clone());
                }
            } else if let Some(old) = adding
                .then(|| replaced_machine(&machines, &machine))
                .flatten()
            {
                // The same SSH machine whose host was replaced: take over its
                // saved entry instead of leaving a dead duplicate beside it.
                machine.id = old.id.clone();
                if !named {
                    machine.name = old.name.clone();
                }
                retired.push(state.tunnels.detach(&machine.id));
            }
            machines.retain(|m| m.id != machine.id);
            machines.push(machine.clone());
            write(&path, &machines)?;
            if let Some(kept) = kept {
                kept.keep(&machine);
            }
            forget_unsaved_routes(&machines);
            // The new tunnel is the way in now, whatever answered before.
            crate::remote_routes::note_account_route(&machine.environment_id, None);
            state.invalidate_ws(&machine.id);
            retired.push(
                state
                    .tunnels
                    .insert(machine.id.clone(), &machine.environment_id, tunnel),
            );
            drop(_guard);
            drop(retired);
            announce_paired(&app, &machine.environment_id);
            Ok(machine.public())
        });
        // The shared sign-in ends with the job; the handed-over tunnel has its own session.
        job.close_connection();
    });
    Ok(id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_found_computer_must_answer_with_its_own_identity() {
        assert!(check_expected_host(None, "env-a").is_ok());
        assert!(check_expected_host(Some("env-a"), "env-a").is_ok());
        assert_eq!(
            check_expected_host(Some("env-a"), "env-b").unwrap_err(),
            "This address belongs to a different computer"
        );
    }

    fn saved(environment_id: &str, target: &str, local_host: bool, seed: u8) -> StoredMachine {
        StoredMachine {
            id: format!("id-{environment_id}"),
            name: "Machine".into(),
            endpoint: format!("ssh://{target}"),
            environment_id: environment_id.into(),
            token: "token".into(),
            ssh: Some(SshTarget {
                target: target.into(),
                identity_file: None,
                port: None,
                remote_port: 3776,
                alternate: None,
                host_key_alias: None,
            }),
            local_host,
            proof_seed: Some(device_proof::encode_seed(&[seed; 32])),
            tls_ca_pin: None,
        }
    }

    #[test]
    fn pairing_again_names_the_key_already_held_for_that_host() {
        let target = saved("env-new", "Box.Example", false, 0).ssh.unwrap();
        let machines = vec![
            saved("env-a", "other.example", false, 1),
            saved("env-b", "box.example", false, 2),
        ];
        // Same SSH address.
        assert_eq!(earlier_seed(&machines, &target, None), Some([2; 32]));
        // The found account computer wins over the address.
        assert_eq!(
            earlier_seed(&machines, &target, Some("env-a")),
            Some([1; 32])
        );
        // Nothing held: no `--replaces-key`.
        let elsewhere = saved("env-new", "new.example", false, 0).ssh.unwrap();
        assert_eq!(earlier_seed(&machines, &elsewhere, None), None);
        // The local host's own link and a credential without a key are never named.
        let mut keyless = saved("env-c", "box.example", false, 3);
        keyless.proof_seed = None;
        let local = saved("env-d", "box.example", true, 4);
        assert_eq!(earlier_seed(&[keyless, local], &target, None), None);
    }

    #[test]
    fn the_pair_command_carries_the_replaced_key_only_when_one_is_held() {
        for platform in [
            remote_ssh::HostPlatform::Unix,
            remote_ssh::HostPlatform::Windows,
        ] {
            let with = remote_ssh::pairing_script(platform, "Laptop", "new-key", Some("old-key"));
            assert!(with.contains("--proof-key 'new-key' --replaces-key 'old-key' --json"));
            let without = remote_ssh::pairing_script(platform, "Laptop", "new-key", None);
            assert!(!without.contains("--replaces-key"));
            assert!(without.contains("--proof-key 'new-key' --json"));
        }
    }
}
