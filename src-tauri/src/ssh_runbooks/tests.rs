use super::*;
fn ledger_file() -> PathBuf {
    std::env::temp_dir()
        .join(format!("bycoda-runbooks-{}", uuid::Uuid::new_v4()))
        .join("ssh-runbooks.json")
}
fn save_at(path: &Path, profile: &Profile, expected: Option<u64>) -> Result<Profile, String> {
    with_ledger(path, |ledger| save(ledger, profile, expected))
}
fn claim_at(path: &Path, status: &RunStatus) -> Result<ClaimResult, String> {
    with_ledger(path, |ledger| claim(ledger, status))
}
fn definition_at(path: &Path, id: &str) -> Option<Value> {
    read_ledger(path, |ledger| Ok(definition(ledger, id))).unwrap()
}
fn run_at(path: &Path, id: &str) -> Result<Option<RunStatus>, String> {
    read_ledger(path, |ledger| read_run(ledger, id))
}
fn abandon_at(
    path: &Path,
    owner: &str,
    run_id: &str,
    automation_id: &str,
    revision: u64,
) -> Result<(), String> {
    with_ledger(path, |ledger| {
        abandon_missing(ledger, owner, run_id, automation_id, revision)
    })
}
fn drop_run(path: &Path, id: &str) {
    with_ledger(path, |ledger| {
        ledger.runs.remove(id);
        Ok(())
    })
    .unwrap();
}
fn draft() -> Profile {
    Profile {
        triggers: None,
        id: "book-one".into(),
        name: "Owned runbook".into(),
        revision: 0,
        script: "printf 'RUNBOOK_BODY_NEVER_IN_RUN_METADATA'\n".into(),
        shell: RemoteShellKind::Posix,
        target_ids: vec!["server-one".into(), "server-two".into()],
        limits: ExecutionLimits {
            concurrency: 2,
            timeout_seconds: 10,
        },
    }
}
fn status(book: &Profile, id: &str) -> RunStatus {
    RunStatus {
        run_id: id.into(),
        automation_id: book.id.clone(),
        revision: book.revision,
        owner: "main".into(),
        digest: "a".repeat(64),
        targets: book
            .target_ids
            .iter()
            .map(|id| ssh_execution::TargetOutcome {
                server_id: id.clone(),
                state: TargetState::Queued,
                exit_code: None,
                reason: None,
            })
            .collect(),
    }
}
#[test]
fn run_claimed_in_this_process_stays_queued_on_load_but_earlier_run_is_recovered() {
    let path = ledger_file();
    let book = save_at(&path, &draft(), None).unwrap();
    claim_at(&path, &status(&book, "live-run")).unwrap();
    claim_at(&path, &status(&book, "old-run")).unwrap();
    with_ledger(&path, |ledger| {
        ledger.runs.get_mut("old-run").unwrap()["createdAt"] = json!(0);
        Ok(())
    })
    .unwrap();
    let live = load_run_with(&path, "main", "live-run").unwrap().unwrap();
    assert!(live
        .targets
        .iter()
        .all(|t| t.state == TargetState::Queued && t.reason.is_none()));
    let old = load_run_with(&path, "main", "old-run").unwrap().unwrap();
    assert!(old.targets.iter().all(|t| t.state == TargetState::Unknown
        && t.reason.as_deref() == Some("interrupted_after_restart")));
    assert!(load_run_with(&path, "another-window", "live-run").is_err());
}
#[test]
fn cas_preserves_unknown_metadata_and_manual_only_policy() {
    let path = ledger_file();
    let first = save_at(&path, &draft(), None).unwrap();
    assert_eq!(first.revision, 1);
    with_ledger(&path, |ledger| {
        ledger.runbooks.get_mut(&first.id).unwrap()["future"] = json!({"otherSession":"preserved"});
        Ok(())
    })
    .unwrap();
    let mut edit = first.clone();
    edit.name = "Changed".into();
    let second = save_at(&path, &edit, Some(1)).unwrap();
    assert_eq!(second.revision, 2);
    assert!(save_at(&path, &edit, Some(1)).is_err());
    let value = definition_at(&path, &first.id).unwrap();
    assert_eq!(value["future"]["otherSession"], "preserved");
    assert_eq!(value["enabled"], false);
    assert_eq!(value["nextRunAt"], 0);
    assert_eq!(value["triggers"], json!([]));
    assert_eq!(
        read_ledger(&path, |ledger| get(ledger, &first.id)).unwrap(),
        second
    );
}
#[test]
fn ledger_survives_reload_from_disk() {
    let path = ledger_file();
    let book = save_at(&path, &draft(), None).unwrap();
    claim_at(&path, &status(&book, "persisted-run")).unwrap();
    assert!(run_at(&path, "persisted-run").unwrap().is_some());
    assert!(load(&path).unwrap().claims.len() == 1);
    std::fs::write(&path, b"{not json").unwrap();
    assert!(save_at(&path, &draft(), None).is_err());
}
#[test]
fn claims_are_metadata_only_and_duplicate_status_never_replays() {
    let path = ledger_file();
    let book = save_at(&path, &draft(), None).unwrap();
    let initial = status(&book, "run-one");
    assert!(matches!(
        claim_at(&path, &initial).unwrap(),
        ClaimResult::Claimed
    ));
    assert!(
        matches!(claim_at(&path, &initial).unwrap(), ClaimResult::Existing(found) if found == initial)
    );
    let raw = read_ledger(&path, |ledger| {
        Ok(serde_json::to_string(&ledger.runs["run-one"]).unwrap())
    })
    .unwrap();
    assert!(!raw.contains("RUNBOOK_BODY_NEVER_IN_RUN_METADATA"));
    assert!(!raw.contains("prompt"));
    assert!(!raw.contains("stdout"));
    assert!(read_ledger(&path, |ledger| ensure_not_active(ledger, &book.id)).is_err());
    let mut wrong = initial.clone();
    wrong.owner = "another-window".into();
    assert!(with_ledger(&path, |ledger| update(ledger, &wrong)).is_err());
    let mut complete = initial;
    for target in &mut complete.targets {
        target.state = TargetState::Exited;
        target.exit_code = Some(0);
    }
    with_ledger(&path, |ledger| update(ledger, &complete)).unwrap();
    read_ledger(&path, |ledger| ensure_not_active(ledger, &book.id)).unwrap();
    assert_eq!(run_at(&path, "run-one").unwrap().unwrap(), complete);
}
#[test]
fn stale_revision_claim_leaves_no_execution_authority() {
    let path = ledger_file();
    let book = save_at(&path, &draft(), None).unwrap();
    let mut stale = status(&book, "stale-run");
    stale.revision += 1;
    assert!(claim_at(&path, &stale).is_err());
    let ledger = load(&path).unwrap();
    assert!(ledger.claims.is_empty());
    assert!(ledger.runs.is_empty());
}
#[test]
fn deleting_a_runbook_recovers_runs_left_running_by_an_earlier_process() {
    let path = ledger_file();
    let book = save_at(&path, &draft(), None).unwrap();
    claim_at(&path, &status(&book, "old-run")).unwrap();
    with_ledger(&path, |ledger| {
        ledger.runs.get_mut("old-run").unwrap()["createdAt"] = json!(0);
        Ok(())
    })
    .unwrap();
    with_ledger(&path, |ledger| remove(ledger, &book.id, book.revision)).unwrap();
    assert!(run_at(&path, "old-run").unwrap().unwrap().finished());
}
#[test]
fn recovery_settles_unknown_and_deletion_keeps_non_replay_identity_without_script() {
    let path = ledger_file();
    let book = save_at(&path, &draft(), None).unwrap();
    let initial = status(&book, "owned-run");
    claim_at(&path, &initial).unwrap();
    assert!(with_ledger(&path, |ledger| remove(ledger, &book.id, book.revision)).is_err());
    with_ledger(&path, |ledger| recover_run(ledger, "owned-run")).unwrap();
    let recovered = run_at(&path, "owned-run").unwrap().unwrap();
    assert!(recovered.finished());
    assert!(recovered
        .targets
        .iter()
        .all(|t| t.state == TargetState::Unknown
            && t.reason.as_deref() == Some("interrupted_after_restart")));
    assert!(
        matches!(claim_at(&path, &initial).unwrap(), ClaimResult::Existing(found) if found == recovered)
    );
    drop_run(&path, "owned-run");
    assert!(claim_at(&path, &initial).is_err());
    with_ledger(&path, |ledger| remove(ledger, &book.id, book.revision)).unwrap();
    assert!(read_ledger(&path, |ledger| get(ledger, &book.id)).is_err());
    assert!(save_at(&path, &draft(), None).is_err());
    let value = definition_at(&path, &book.id).unwrap();
    assert_eq!(value["sshRunbookDeleted"], true);
    assert!(value.get("sshRunbook").is_none());
    assert!(!serde_json::to_string(&value)
        .unwrap()
        .contains("RUNBOOK_BODY_NEVER_IN_RUN_METADATA"));
    let claimed = load(&path)
        .unwrap()
        .claims
        .contains(&claim_key(&book.id, "ssh-run:owned-run"));
    assert!(claimed);
}
#[test]
fn global_run_claim_survives_trim_and_blocks_reuse_by_another_runbook() {
    let path = ledger_file();
    let one = save_at(&path, &draft(), None).unwrap();
    claim_at(&path, &status(&one, "global-run")).unwrap();
    with_ledger(&path, |ledger| recover_run(ledger, "global-run")).unwrap();
    drop_run(&path, "global-run");
    let mut second = draft();
    second.id = "book-two".into();
    let second = save_at(&path, &second, None).unwrap();
    assert!(claim_at(&path, &status(&second, "global-run")).is_err());
}
#[test]
fn bounded_targets_scripts_and_collection_prevent_ambiguous_or_unbounded_saves() {
    let path = ledger_file();
    let mut invalid = draft();
    invalid.target_ids.push(invalid.target_ids[0].clone());
    assert!(save_at(&path, &invalid, None).is_err());
    invalid = draft();
    invalid.script = "-----BEGIN OPENSSH PRIVATE KEY-----".into();
    assert!(save_at(&path, &invalid, None).is_err());
    invalid = draft();
    invalid.script = "x".repeat(65537);
    assert!(save_at(&path, &invalid, None).is_err());
    invalid = draft();
    invalid.limits.concurrency = 5;
    assert!(save_at(&path, &invalid, None).is_err());
    with_ledger(&path, |ledger| {
        for index in 0..256 {
            let mut book = draft();
            book.id = format!("book-{index}");
            save(ledger, &book, None)?;
        }
        Ok(())
    })
    .unwrap();
    assert!(save_at(&path, &draft(), None).is_err());
}
#[test]
fn schedules_materialize_one_metadata_only_review_and_never_claim_execution() {
    let path = ledger_file();
    let mut draft = draft();
    draft.triggers = Some(Triggers {
        startup_server_ids: vec!["server-one".into()],
        interval_minutes: Some(5),
        next_run_at: Some(1),
    });
    let book = save_at(&path, &draft, None).unwrap();
    let due = book.triggers.as_ref().unwrap().next_run_at.unwrap();
    assert!(due > 1);
    let pending = |now: i64| with_ledger(&path, |ledger| pending_intents(ledger, now)).unwrap();
    assert!(pending(due - 1).is_empty());
    let first = pending(due);
    assert_eq!(first.len(), 1);
    assert_eq!(first[0].status, "pendingReview");
    assert_eq!(pending(due + 600_000)[0].id, first[0].id);
    let ledger = load(&path).unwrap();
    assert!(ledger.claims.is_empty());
    let raw = serde_json::to_string(&ledger.runs).unwrap();
    assert!(!raw.contains("RUNBOOK_BODY"));
    assert!(!raw.contains("sshExecution"));
    let mut edited = read_ledger(&path, |ledger| get(ledger, &book.id)).unwrap();
    edited.name = "Renamed".into();
    let saved = save_at(&path, &edited, Some(book.revision)).unwrap();
    assert_eq!(
        saved.triggers.as_ref().unwrap().next_run_at,
        edited.triggers.as_ref().unwrap().next_run_at
    );
    assert!(read_ledger(&path, |ledger| validate_intent(
        ledger,
        &first[0].id,
        &saved
    ))
    .is_err());
}
#[test]
fn review_intent_and_durable_run_claim_commit_together_and_cannot_replay() {
    let path = ledger_file();
    let book = save_at(&path, &draft(), None).unwrap();
    let make = |created: i64| {
        with_ledger(&path, |ledger| {
            create_intent(ledger, &book, "startup", Some("server-one".into()), created)
        })
        .unwrap()
    };
    let intent = make(100);
    assert_eq!(make(101).id, intent.id);
    let claim_with = |status: &RunStatus| {
        with_ledger(&path, |ledger| {
            claim_with_intent(ledger, status, Some(&intent.id))
        })
    };
    // A failed claim must leave the review pending and the run unclaimed.
    let mut stale = status(&book, "intent-run");
    stale.revision += 1;
    assert!(claim_with(&stale).is_err());
    let pending = read_ledger(&path, |ledger| read_intent(ledger, &intent.id)).unwrap();
    assert_eq!(pending.status, "pendingReview");
    assert!(run_at(&path, "intent-run").unwrap().is_none());
    assert!(matches!(
        claim_with(&status(&book, "intent-run")).unwrap(),
        ClaimResult::Claimed
    ));
    let consumed = read_ledger(&path, |ledger| read_intent(ledger, &intent.id)).unwrap();
    assert_eq!(consumed.status, "consumed");
    assert!(claim_with(&status(&book, "second-run")).is_err());
    assert!(run_at(&path, "second-run").unwrap().is_none());
}
#[test]
fn dismissed_intent_cannot_be_dismissed_again() {
    let path = ledger_file();
    let book = save_at(&path, &draft(), None).unwrap();
    let intent = with_ledger(&path, |ledger| {
        create_intent(ledger, &book, "startup", Some("server-one".into()), 5)
    })
    .unwrap();
    ssh_runbook_dismiss_intent_with(&path, intent.id.clone(), || {}).unwrap();
    assert!(ssh_runbook_dismiss_intent_with(&path, intent.id, || {}).is_err());
    assert!(ssh_runbook_pending_intents_with(&path, || 0)
        .unwrap()
        .is_empty());
}
#[test]
fn trigger_associations_are_explicit_unique_and_cannot_target_other_servers() {
    let path = ledger_file();
    let mut draft = draft();
    draft.triggers = Some(Triggers {
        startup_server_ids: vec!["unrelated".into()],
        ..Default::default()
    });
    assert!(save_at(&path, &draft, None).is_err());
    draft.triggers.as_mut().unwrap().startup_server_ids =
        vec!["server-one".into(), "server-one".into()];
    assert!(save_at(&path, &draft, None).is_err());
    draft.triggers.as_mut().unwrap().startup_server_ids.clear();
    draft.triggers.as_mut().unwrap().interval_minutes = Some(0);
    assert!(save_at(&path, &draft, None).is_err());
}
#[test]
fn explicit_abandon_after_preclaim_rejection_blocks_late_start_and_allows_fresh_review_identity() {
    let path = ledger_file();
    let book = save_at(&path, &draft(), None).unwrap();
    let old = status(&book, "rejected-start");
    let mut edited = book.clone();
    edited.name = "Changed concurrently".into();
    let current = save_at(&path, &edited, Some(book.revision)).unwrap();
    assert!(claim_at(&path, &old).is_err());
    abandon_at(&path, "main", &old.run_id, &book.id, book.revision).unwrap();
    assert!(run_at(&path, &old.run_id).unwrap().is_none());
    // The late native command cannot acquire the original run ID, even if it
    // has already resolved a now-current profile and a fresh review ticket.
    let late = status(&current, &old.run_id);
    assert!(claim_at(&path, &late).is_err());
    assert!(matches!(
        claim_at(&path, &status(&current, "explicit-fresh-start")).unwrap(),
        ClaimResult::Claimed
    ));
}
#[test]
fn abandonment_is_owner_and_origin_bound_and_rejects_claimed_or_trimmed_runs() {
    let path = ledger_file();
    let book = save_at(&path, &draft(), None).unwrap();
    abandon_at(&path, "main", "missing-one", &book.id, book.revision).unwrap();
    assert!(abandon_at(&path, "main", "missing-one", &book.id, book.revision).is_ok());
    assert!(abandon_at(&path, "foreign", "missing-one", &book.id, book.revision).is_err());
    assert!(abandon_at(&path, "main", "missing-one", &book.id, book.revision + 1).is_err());
    let mut other = draft();
    other.id = "other-book".into();
    let other = save_at(&path, &other, None).unwrap();
    assert!(abandon_at(&path, "main", "missing-one", &other.id, other.revision).is_err());
    let run = status(&book, "claimed-one");
    claim_at(&path, &run).unwrap();
    assert!(abandon_at(&path, "main", &run.run_id, &book.id, book.revision).is_err());
    with_ledger(&path, |ledger| recover_run(ledger, &run.run_id)).unwrap();
    drop_run(&path, &run.run_id);
    assert!(abandon_at(&path, "main", &run.run_id, &book.id, book.revision).is_err());
}
