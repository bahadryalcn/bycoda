//! A pooled HTTP client that never reuses a connection the Host may already have closed.
//!
//! The Host closes an idle connection after about 66 s (`keepAliveTimeout` in
//! `host/server/http.ts`). A connection that stays in ureq's pool after that turns into a reset
//! once the operating system drops the Host's half (60 s later on macOS). ureq checks a pooled
//! connection before it reuses it, but a reset found by that check fails the request before
//! anything is sent, once for each dead connection. ureq 2 has no idle limit and takes the newest
//! connection first, so the older ones can stay unused that long.
//!
//! Replacing the whole client before that age keeps such connections from being reused without
//! sending any request twice. A running request keeps its own client and finishes normally.
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant, SystemTime};

// ureq keys each agent's connections by origin. Separate agents prevent a
// connection established under one pin from being reused under another.
pub(crate) fn pinned_agent(pin: &str) -> Result<ureq::Agent, String> {
    static POOLS: Mutex<Vec<(String, Moment, ureq::Agent)>> = Mutex::new(Vec::new());
    let mut pools = POOLS.lock().unwrap_or_else(PoisonError::into_inner);
    let now = Moment::now();
    pools.retain(|(_, created, _)| !created.expired_at(now));
    if let Some((_, _, agent)) = pools.iter().find(|(key, _, _)| key == pin) {
        return Ok(agent.clone());
    }
    let agent = super::pinned_tls::ureq_agent(Some(pin), super::DEFAULT_RPC_TIMEOUT)?;
    if pools.len() == 16 {
        pools.remove(0);
    }
    pools.push((pin.to_owned(), now, agent.clone()));
    Ok(agent)
}

/// Well under the Host's idle limit, so no pooled connection reaches it.
const MAX_POOL_AGE: Duration = Duration::from_secs(45);

#[derive(Clone, Copy)]
struct Moment {
    /// Unaffected by clock changes, but may stand still while this computer sleeps.
    running: Instant,
    /// Counts sleep, during which a Host on another machine keeps closing idle connections.
    wall: SystemTime,
}

impl Moment {
    fn now() -> Self {
        Self {
            running: Instant::now(),
            wall: SystemTime::now(),
        }
    }

    /// A wall clock that was set back says nothing about the age, so it counts as expired.
    fn expired_at(self, now: Self) -> bool {
        now.running.saturating_duration_since(self.running) >= MAX_POOL_AGE
            || now
                .wall
                .duration_since(self.wall)
                .map_or(true, |age| age >= MAX_POOL_AGE)
    }
}

pub(crate) struct PooledAgent {
    build: fn() -> ureq::Agent,
    current: Mutex<Option<(Moment, ureq::Agent)>>,
}

impl PooledAgent {
    pub(crate) const fn new(build: fn() -> ureq::Agent) -> Self {
        Self {
            build,
            current: Mutex::new(None),
        }
    }

    /// The client for one request or transfer. Do not store it: its pool would outlive the limit.
    pub(crate) fn get(&self) -> ureq::Agent {
        self.get_at(Moment::now())
    }

    fn get_at(&self, now: Moment) -> ureq::Agent {
        let mut current = self.current.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some((created, agent)) = current.as_ref() {
            if !created.expired_at(now) {
                return agent.clone();
            }
        }
        let agent = (self.build)();
        *current = Some((now, agent.clone()));
        agent
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::sync::mpsc;

    fn pool() -> PooledAgent {
        PooledAgent::new(|| {
            ureq::AgentBuilder::new()
                .max_idle_connections_per_host(4)
                .timeout(Duration::from_secs(5))
                .build()
        })
    }

    fn later(moment: Moment, running: Duration, wall: Duration) -> Moment {
        Moment {
            running: moment.running + running,
            wall: moment.wall + wall,
        }
    }

    fn reply(stream: &mut TcpStream) {
        stream
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok")
            .unwrap();
    }

    fn post(agent: &ureq::Agent, url: &str) -> Result<String, Box<ureq::Error>> {
        let response = agent.post(url).send_string("{}").map_err(Box::new)?;
        Ok(response.into_string().unwrap())
    }

    /// Answers one request and resets its connection on demand, then answers one more on a new
    /// connection. Closing a socket that still has unread data sends a reset.
    fn resetting_server() -> (String, mpsc::Sender<()>, mpsc::Receiver<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/rpc", listener.local_addr().unwrap());
        let (reset, reset_asked) = mpsc::channel();
        let (reset_done, done) = mpsc::channel();
        std::thread::spawn(move || {
            let (mut first, _) = listener.accept().unwrap();
            first.read_exact(&mut [0; 1]).unwrap();
            reply(&mut first);
            reset_asked.recv().unwrap();
            drop(first);
            reset_done.send(()).unwrap();
            let (mut second, _) = listener.accept().unwrap();
            let mut request = Vec::new();
            while !request.ends_with(b"\r\n\r\n{}") {
                let mut byte = [0; 1];
                second.read_exact(&mut byte).unwrap();
                request.push(byte[0]);
            }
            reply(&mut second);
        });
        (url, reset, done)
    }

    /// A client whose only pooled connection has been reset, and when it was created.
    fn pool_with_a_reset_connection() -> (PooledAgent, Moment, String) {
        let (url, reset, done) = resetting_server();
        let pool = pool();
        let start = Moment::now();
        assert_eq!(post(&pool.get_at(start), &url).unwrap(), "ok");
        reset.send(()).unwrap();
        done.recv().unwrap();
        // The reset crosses loopback after the server's close returns.
        std::thread::sleep(Duration::from_millis(200));
        (pool, start, url)
    }

    #[test]
    fn a_reset_pooled_connection_fails_the_next_request_on_the_same_client() {
        // The ureq behaviour this module exists for. If this starts passing the request, the
        // client replacement may no longer be needed.
        let (pool, start, url) = pool_with_a_reset_connection();
        let error = post(&pool.get_at(start), &url).unwrap_err();
        assert!(matches!(*error, ureq::Error::Transport(_)), "{error}");
    }

    #[test]
    fn a_client_past_its_age_never_reuses_its_old_connections() {
        let (pool, start, url) = pool_with_a_reset_connection();
        let now = later(start, MAX_POOL_AGE, MAX_POOL_AGE);
        assert_eq!(post(&pool.get_at(now), &url).unwrap(), "ok");
    }

    #[test]
    fn a_client_is_replaced_after_sleep_even_if_the_running_clock_stood_still() {
        let (pool, start, url) = pool_with_a_reset_connection();
        let now = later(start, Duration::ZERO, MAX_POOL_AGE);
        assert_eq!(post(&pool.get_at(now), &url).unwrap(), "ok");
    }

    #[test]
    fn a_wall_clock_set_back_still_replaces_the_client() {
        let (pool, start, url) = pool_with_a_reset_connection();
        let now = Moment {
            running: start.running,
            wall: start.wall - Duration::from_secs(3600),
        };
        assert_eq!(post(&pool.get_at(now), &url).unwrap(), "ok");
    }

    #[test]
    fn a_young_client_keeps_reusing_its_connection() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/rpc", listener.local_addr().unwrap());
        // Serves exactly one connection: a second one would never be answered.
        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            for _ in 0..2 {
                let mut request = Vec::new();
                while !request.ends_with(b"\r\n\r\n{}") {
                    let mut byte = [0; 1];
                    stream.read_exact(&mut byte).unwrap();
                    request.push(byte[0]);
                }
                reply(&mut stream);
            }
        });
        let pool = pool();
        let start = Moment::now();
        assert_eq!(post(&pool.get_at(start), &url).unwrap(), "ok");
        let almost = MAX_POOL_AGE - Duration::from_millis(1);
        let now = later(start, almost, almost);
        assert_eq!(post(&pool.get_at(now), &url).unwrap(), "ok");
    }
}
