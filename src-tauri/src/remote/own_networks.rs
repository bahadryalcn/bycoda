//! The IPv4 networks this computer is on now. An address like 192.168.1.20 means
//! a different computer on every home network, so a home-network route is only
//! worth preferring while this computer is on the network it belongs to.
use crate::remote_routes::is_tailscale_ip;
use std::net::Ipv4Addr;

/// Every usable IPv4 address of this computer with its netmask, sorted.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct OwnNetworks(Vec<(Ipv4Addr, Ipv4Addr)>);

impl OwnNetworks {
    pub(crate) fn new(addresses: impl IntoIterator<Item = (Ipv4Addr, Ipv4Addr)>) -> Self {
        let mut addresses: Vec<_> = addresses
            .into_iter()
            .filter(|(ip, _)| !ip.is_loopback() && !ip.is_link_local() && !ip.is_unspecified())
            .collect();
        addresses.sort();
        addresses.dedup();
        Self(addresses)
    }

    /// `None` when the system would not list its addresses: nothing is then known,
    /// and no route is treated as foreign.
    #[cfg(not(test))]
    pub(crate) fn current() -> Option<Self> {
        system::addresses().map(Self::new)
    }

    /// Tests must not depend on the network of the machine that runs them.
    #[cfg(test)]
    pub(crate) fn current() -> Option<Self> {
        tests::PRETEND.with(|networks| networks.borrow().clone())
    }

    pub(crate) fn has_tailscale(&self) -> bool {
        self.0.iter().any(|(ip, _)| is_tailscale_ip(*ip))
    }

    /// Whether `ip` is on a network this computer is directly attached to.
    /// Tailscale's own address says nothing about the home network.
    pub(crate) fn contains(&self, ip: Ipv4Addr) -> bool {
        self.0
            .iter()
            .filter(|(own, _)| !is_tailscale_ip(*own))
            .any(|(own, mask)| {
                let mask = u32::from(*mask);
                mask != 0 && u32::from(*own) & mask == u32::from(ip) & mask
            })
    }

    /// A home-network address of some other network than the ones we are on.
    pub(crate) fn is_foreign_lan(&self, ip: Ipv4Addr) -> bool {
        ip.is_private() && !self.contains(ip)
    }
}

#[cfg(windows)]
mod system {
    use std::net::Ipv4Addr;
    use windows_sys::Win32::{
        Foundation::{ERROR_INSUFFICIENT_BUFFER, NO_ERROR},
        NetworkManagement::IpHelper::{
            GetIpAddrTable, MIB_IPADDRROW_XP, MIB_IPADDRTABLE, MIB_IPADDR_DELETED,
            MIB_IPADDR_DISCONNECTED,
        },
    };

    pub(super) fn addresses() -> Option<Vec<(Ipv4Addr, Ipv4Addr)>> {
        let mut size = 0u32;
        let mut buffer: Vec<u64> = Vec::new();
        // The table can grow between the size query and the read, so retry a few times.
        for _ in 0..3 {
            let status = unsafe { GetIpAddrTable(buffer.as_mut_ptr().cast(), &mut size, 0) };
            if status == NO_ERROR {
                return Some(rows(&buffer));
            }
            if status != ERROR_INSUFFICIENT_BUFFER {
                return None;
            }
            // u64 storage keeps the table aligned for its row structs.
            buffer = vec![0; (size as usize).div_ceil(8)];
        }
        None
    }

    fn rows(buffer: &[u64]) -> Vec<(Ipv4Addr, Ipv4Addr)> {
        if buffer.len() * 8 < std::mem::size_of::<MIB_IPADDRTABLE>() {
            return Vec::new();
        }
        let header = buffer.as_ptr().cast::<MIB_IPADDRTABLE>();
        // SAFETY: GetIpAddrTable wrote a table of this layout into `buffer`, which
        // holds the header; its rows follow it. The rows are read through a pointer
        // to the first one, since the declared row array has length one.
        unsafe {
            let count = (*header).dwNumEntries as usize;
            let first = std::ptr::addr_of!((*header).table).cast::<MIB_IPADDRROW_XP>();
            std::slice::from_raw_parts(first, count)
                .iter()
                .filter(|row| {
                    u32::from(row.wType) & (MIB_IPADDR_DELETED | MIB_IPADDR_DISCONNECTED) == 0
                })
                // Both values are stored in network byte order.
                .map(|row| {
                    (
                        Ipv4Addr::from(row.dwAddr.to_ne_bytes()),
                        Ipv4Addr::from(row.dwMask.to_ne_bytes()),
                    )
                })
                .collect()
        }
    }
}

#[cfg(unix)]
mod system {
    use std::net::Ipv4Addr;

    pub(super) fn addresses() -> Option<Vec<(Ipv4Addr, Ipv4Addr)>> {
        let mut list: *mut libc::ifaddrs = std::ptr::null_mut();
        // SAFETY: getifaddrs fills `list` on success, and it is freed below.
        if unsafe { libc::getifaddrs(&mut list) } != 0 {
            return None;
        }
        let mut found = Vec::new();
        let mut entry = list;
        while !entry.is_null() {
            // SAFETY: every entry of the list stays valid until freeifaddrs.
            let current = unsafe { &*entry };
            let up = current.ifa_flags & (libc::IFF_UP as libc::c_uint) != 0;
            if up {
                if let (Some(ip), Some(mask)) = (ipv4(current.ifa_addr), ipv4(current.ifa_netmask))
                {
                    found.push((ip, mask));
                }
            }
            entry = current.ifa_next;
        }
        // SAFETY: `list` came from getifaddrs and is not used after this.
        unsafe { libc::freeifaddrs(list) };
        Some(found)
    }

    fn ipv4(address: *const libc::sockaddr) -> Option<Ipv4Addr> {
        if address.is_null() {
            return None;
        }
        // SAFETY: a non-null sockaddr from getifaddrs has a readable family, and an
        // AF_INET one is a sockaddr_in.
        unsafe {
            if i32::from((*address).sa_family) != libc::AF_INET {
                return None;
            }
            let address = address.cast::<libc::sockaddr_in>().read_unaligned();
            Some(Ipv4Addr::from(address.sin_addr.s_addr.to_ne_bytes()))
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::cell::RefCell;

    thread_local! {
        pub(super) static PRETEND: RefCell<Option<OwnNetworks>> = const { RefCell::new(None) };
    }

    /// Runs `action` as if this computer had these addresses (on this thread only).
    pub(crate) fn with_networks<T>(networks: &[(&str, &str)], action: impl FnOnce() -> T) -> T {
        PRETEND.with(|current| *current.borrow_mut() = Some(networks_of(networks)));
        let result = action();
        PRETEND.with(|current| *current.borrow_mut() = None);
        result
    }

    pub(crate) fn networks_of(networks: &[(&str, &str)]) -> OwnNetworks {
        OwnNetworks::new(
            networks
                .iter()
                .map(|(ip, mask)| (ip.parse().unwrap(), mask.parse().unwrap())),
        )
    }

    /// The real table: every computer has its loopback address with a /8 mask.
    #[test]
    fn the_system_lists_this_computers_addresses_with_their_masks() {
        let found = system::addresses().expect("the address table is readable");
        let loopback = (Ipv4Addr::LOCALHOST, Ipv4Addr::new(255, 0, 0, 0));
        assert!(found.contains(&loopback), "{} rows", found.len());
    }

    #[test]
    fn only_an_address_on_an_attached_network_is_home() {
        let own = networks_of(&[
            ("192.168.1.7", "255.255.255.0"),
            ("100.70.0.1", "255.255.255.255"),
            ("127.0.0.1", "255.0.0.0"),
            ("169.254.3.4", "255.255.0.0"),
        ]);
        let ip = |value: &str| value.parse::<Ipv4Addr>().unwrap();
        assert!(!own.is_foreign_lan(ip("192.168.1.20")));
        assert!(own.is_foreign_lan(ip("192.168.0.20")));
        assert!(own.is_foreign_lan(ip("10.0.0.5")));
        // Tailscale and public addresses are never a home network.
        assert!(!own.is_foreign_lan(ip("100.70.0.9")));
        assert!(!own.is_foreign_lan(ip("8.8.8.8")));
        assert!(own.has_tailscale());
        assert_eq!(own.0.len(), 2);
    }
}
