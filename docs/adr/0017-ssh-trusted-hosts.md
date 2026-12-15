# Desktop-managed SSH hosts trust SSH, not a host link

Status: accepted. Amends ADR 0013 (transport credential) and ADR 0015 (enrollment path 2) for
desktop-managed SSH hosts only. Every other Remote v2 path is unchanged.

A desktop-managed SSH host does not enroll with the account API and holds no host link, grant
or host-minted credential. Trust comes from what the user already configured in OpenSSH: the
desktop connects with the user's key, `StrictHostKeyChecking=yes` pins the host key, agent
and X11 forwarding are off, and the desktop runs every command it needs over that verified
connection. The host never contacts Synara's servers.

The forwarded socket is still not loopback (ADR 0013 holds). The host's server accepts it only
with a separate SSH capability: 32 random bytes in `~/.synara-ssh/<scope>/ssh-capability`,
mode 0600, rotated when the desktop forgets the host. The desktop reads it over SSH for each
connection and keeps it in memory. It is not the host's local owner token
(`SYNARA_AUTH_TOKEN`), which never leaves the host. Capability sessions are bridged exactly
like Remote v2 clients: `role: client`, `accessOrigin: remote`, a `remote-device:ssh`
principal, owner-only RPCs refused and native-only surfaces denied (ADR 0014).

Alto still covers SSH hosts, but the controller enforces it instead of the host: before every
SSH dial and every 60 seconds while connected, the desktop asks the account API for a remote
entitlement under the same policy as host authorization (Alto when enforced, otherwise the
beta allowlist) and closes the session when it is refused. Accepted trade-off: a modified
desktop could skip the check, just as the user already controls a machine they can SSH into.
Revocation is "forget the host" (rotates the capability) or removing the SSH key; there is no
cloud push for SSH hosts.

Rejected: enrolling SSH hosts through the account API (the first version of this feature).
It made every host reach the account API, added a host link, lease, grant and TLS anchor that
could each fail during setup, and duplicated what SSH already proves. Also rejected: using the
host's owner token over SSH, which would bypass client-role limits and remote admission.
