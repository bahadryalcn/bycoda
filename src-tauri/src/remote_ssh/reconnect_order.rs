//! The addresses a dropped machine is dialed on, best first. All of them are
//! checked at once and the first good answer decides, so a silent home address
//! does not hold up the Tailscale one next to it. Two names of one computer
//! (an ssh-config alias and its IP, say) count as one address.
use super::race::{Race, GRACE};
use super::{
    config_cache, known_host_key_name_from_config, parse_ssh_config_dump,
    rank_dials_with_reachability_for, raw_candidates, ssh_config_dump_until,
    ssh_server_reachable_from_dump, SshTarget,
};
use std::sync::{mpsc, Arc};
use std::time::{Duration, Instant};

/// What an address leads to: two addresses with the same one are the same dial.
type Destination = (Option<String>, String, u16);

type Resolve = dyn Fn(&SshTarget) -> Option<String> + Send + Sync;
type Reach = dyn Fn(&str) -> Option<bool> + Send + Sync;

/// How an address is looked up and checked; replaced in tests.
pub(super) struct Probes {
    /// `ssh -G`, or what it answered last time.
    pub(super) resolve: Box<Resolve>,
    /// Whether the address in that answer accepts a connection.
    pub(super) reach: Box<Reach>,
    /// How long a working address waits for a better one.
    pub(super) grace: Duration,
}

enum Answer {
    Resolved(Option<String>),
    Reached(Option<bool>),
}

pub(super) fn order(target: &SshTarget, deadline: Instant) -> Vec<(SshTarget, Option<bool>)> {
    let probes = Probes {
        resolve: Box::new(move |dial| {
            config_cache::for_reconnect(dial)
                .or_else(|| ssh_config_dump_until(dial, Some(deadline)))
        }),
        reach: Box::new(move |dump| ssh_server_reachable_from_dump(dump, Some(deadline))),
        grace: GRACE,
    };
    order_with(target, deadline, probes)
}

pub(super) fn order_with(
    target: &SshTarget,
    deadline: Instant,
    probes: Probes,
) -> Vec<(SshTarget, Option<bool>)> {
    let raw = raw_candidates(target);
    let saved = raw[0].clone();
    let dials = crate::remote_routes::arrange(target, raw.clone());
    if dials.len() == 1 {
        return dials.into_iter().map(|dial| (dial, None)).collect();
    }
    let is_saved = |dial: &SshTarget| dial.target == saved.target && dial.port == saved.port;
    let saved_at = dials.iter().position(is_saved);
    let mut race = Race::new(dials.len(), probes.grace);
    let probes = Arc::new(probes);
    let (send, receive) = mpsc::channel();
    for (index, dial) in dials.iter().cloned().enumerate() {
        let (send, probes) = (send.clone(), probes.clone());
        std::thread::spawn(move || {
            let dump = (probes.resolve)(&dial);
            let _ = send.send((index, Answer::Resolved(dump.clone())));
            let reached = dump.and_then(|dump| (probes.reach)(&dump));
            let _ = send.send((index, Answer::Reached(reached)));
        });
    }
    drop(send);
    let mut dumps: Vec<Option<Option<String>>> = vec![None; dials.len()];
    let mut answers: Vec<Option<bool>> = vec![None; dials.len()];
    loop {
        let now = Instant::now();
        // Another address may only be dialed against the host key filed for the
        // saved one, and only the saved address's own config names that key.
        let key_known = saved.host_key_alias.is_some()
            || race.best().is_some_and(|best| saved_at == Some(best))
            || saved_at.is_none_or(|at| dumps[at].is_some());
        let settled = race.settled(now);
        if (settled && key_known) || now >= deadline {
            break;
        }
        let until = race
            .grace_end()
            .filter(|_| !settled && race.best().is_some())
            .map_or(deadline, |end| end.min(deadline));
        match receive.recv_timeout(until.saturating_duration_since(now)) {
            Ok((index, Answer::Resolved(dump))) => dumps[index] = Some(dump),
            Ok((index, Answer::Reached(answer))) => {
                answers[index] = answer;
                race.note(index, answer == Some(true), Instant::now());
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
    // Names already looked up still help to tell which addresses are the same.
    while let Ok((index, answer)) = receive.try_recv() {
        if let Answer::Resolved(dump) = answer {
            dumps[index] = Some(dump);
        }
    }
    let alias = saved.host_key_alias.clone().or_else(|| {
        let dump = dumps[saved_at?].as_ref()?.as_deref()?;
        known_host_key_name_from_config(dump)
    });
    if alias.is_none() {
        // Without the saved address's config no other address can be checked
        // against its host key: never sign in to one that cannot be.
        let answer = saved_at.and_then(|at| answers[at]);
        return vec![(saved, answer)];
    }
    let destinations: Vec<Option<Destination>> = dumps
        .iter()
        .map(|dump| destination(dump.as_ref()?.as_deref()?))
        .collect();
    let keep = distinct(&dials, &raw, &destinations);
    let pending: Vec<SshTarget> = keep
        .iter()
        .filter(|index| race.pending(**index))
        .map(|index| dials[*index].clone())
        .collect();
    let (candidates, answers): (Vec<_>, Vec<_>) = keep
        .into_iter()
        .map(|index| (dials[index].clone(), answers[index]))
        .unzip();
    let mut ranked =
        rank_dials_with_reachability_for(Some(&saved.target), candidates, answers, true);
    if ranked.iter().any(|(_, answer)| *answer == Some(true)) {
        // One that has not answered yet comes after those that did.
        ranked.sort_by_key(|(dial, _)| pending.contains(dial));
    }
    for (dial, _) in &mut ranked {
        if !is_saved(dial) {
            dial.host_key_alias = alias.clone();
        }
    }
    ranked
}

/// The positions to dial: of several addresses that lead to the same place only
/// one, at the best position any of them had. The owner's own entry stands for
/// the group, because its ssh config can carry a key a bare address does not.
fn distinct(
    dials: &[SshTarget],
    raw: &[SshTarget],
    destinations: &[Option<Destination>],
) -> Vec<usize> {
    let own_order = |index: usize| raw.iter().position(|dial| *dial == dials[index]);
    let mut keep: Vec<usize> = Vec::new();
    for index in 0..dials.len() {
        let twin = destinations[index].as_ref().and_then(|destination| {
            keep.iter()
                .position(|kept| destinations[*kept].as_ref() == Some(destination))
        });
        match twin {
            Some(at) if own_order(index) < own_order(keep[at]) => keep[at] = index,
            Some(_) => {}
            None => keep.push(index),
        }
    }
    keep
}

/// `None` behind a proxy, where the named host is not the one dialed.
pub(super) fn destination(dump: &str) -> Option<Destination> {
    let (host, port) = parse_ssh_config_dump(dump)?;
    let user = dump
        .lines()
        .find_map(|line| line.strip_prefix("user "))
        .map(|user| user.trim().to_string());
    Some((user, host.to_ascii_lowercase(), port))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Barrier, Mutex};

    /// Far beyond any test run: a wait that long shows as a hang, never as a wrong order.
    const LONG: Duration = Duration::from_secs(60);

    fn target(saved: &str, alternate: &str) -> SshTarget {
        SshTarget {
            target: saved.into(),
            identity_file: None,
            port: None,
            remote_port: 3776,
            alternate: Some(alternate.into()),
            host_key_alias: None,
        }
    }

    fn dump(host: &str) -> String {
        format!("user me\nhostname {host}\nport 22\n")
    }

    /// Every address resolves at once to its own host name.
    fn plain(reach: impl Fn(&str) -> Option<bool> + Send + Sync + 'static) -> Probes {
        Probes {
            resolve: Box::new(|dial| {
                Some(dump(dial.target.rsplit('@').next().unwrap_or_default()))
            }),
            reach: Box::new(reach),
            grace: GRACE,
        }
    }

    fn hosts(order: &[(SshTarget, Option<bool>)]) -> Vec<&str> {
        order.iter().map(|(dial, _)| dial.target.as_str()).collect()
    }

    #[test]
    fn a_reachable_address_is_dialed_without_waiting_for_a_silent_one() {
        let target = target("me@silent-order.invalid", "me@answers-order.invalid");
        // Never answers while the order is made.
        let (_silent, never) = mpsc::channel::<()>();
        let never = Mutex::new(never);
        let started = Instant::now();
        let order = order_with(
            &target,
            started + LONG,
            plain(move |dump| {
                if dump.contains("silent-order") {
                    let _ = never.lock().unwrap().recv();
                    return Some(false);
                }
                Some(true)
            }),
        );
        assert!(started.elapsed() < LONG, "waited for the silent address");
        assert_eq!(
            hosts(&order),
            ["me@answers-order.invalid", "me@silent-order.invalid"]
        );
        assert_eq!(order[0].1, Some(true));
        // It is still checked against the saved address's host key.
        assert_eq!(
            order[0].0.host_key_alias.as_deref(),
            Some("silent-order.invalid")
        );
        assert_eq!(order[1].0.host_key_alias, None);
    }

    #[test]
    fn a_better_address_that_answers_within_the_grace_still_wins() {
        let target = target("me@better-order.invalid", "me@faster-order.invalid");
        let (answered, faster) = mpsc::channel();
        let (answered, faster) = (Mutex::new(answered), Mutex::new(faster));
        let order = order_with(
            &target,
            Instant::now() + LONG,
            Probes {
                grace: LONG,
                ..plain(move |dump| {
                    if dump.contains("better-order") {
                        faster.lock().unwrap().recv().unwrap();
                    } else {
                        answered.lock().unwrap().send(()).unwrap();
                    }
                    Some(true)
                })
            },
        );
        assert_eq!(order[0].0.target, "me@better-order.invalid");
    }

    #[test]
    fn two_names_of_one_host_are_dialed_once() {
        let target = target("studio-order", "me@100.64.7.7");
        let same = |_: &SshTarget| Some(dump("100.64.7.7"));
        // Both names are looked up before either answers.
        let looked_up = Barrier::new(2);
        let order = order_with(
            &target,
            Instant::now() + LONG,
            Probes {
                resolve: Box::new(same),
                reach: Box::new(move |_| {
                    looked_up.wait();
                    Some(true)
                }),
                grace: GRACE,
            },
        );
        assert_eq!(hosts(&order), ["studio-order"]);
    }

    #[test]
    fn without_the_saved_address_config_only_the_saved_address_is_dialed() {
        let target = target("me@unknown-order.invalid", "me@other-order.invalid");
        let order = order_with(
            &target,
            Instant::now() + LONG,
            Probes {
                resolve: Box::new(|dial| {
                    (!dial.target.contains("unknown-order")).then(|| dump("other-order.invalid"))
                }),
                reach: Box::new(|_| Some(true)),
                grace: GRACE,
            },
        );
        assert_eq!(hosts(&order), ["me@unknown-order.invalid"]);
    }
}
