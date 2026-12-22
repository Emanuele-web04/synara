# Control agents on a Linux server or VPS from iPhone

Run the Synara command-line server on the server, link it to your Synara account, and pair
your iPhone or iPad with a one-time code. The phone reaches the server through Synara's managed
Cloudflare tunnel, so you open no inbound ports and need no VPN or Mac in between. Projects,
agents, Git and terminals run on the server.

> **Early access.** Headless Linux hosts are not release-qualified yet (see
> [Personal remote connections v2](remote-connections-v2.md#persistence-and-verification)).
> If a step fails, keep the exact command output when you report it.

## Requirements

- A Linux x64 or arm64 server with outbound HTTPS. No inbound ports are needed.
- Node.js 24 (24.10 or newer). The server refuses remote connections on any other Node major
  version and under Bun.
- A Synara CLI release that includes `synara remote code` (newer than 2.0.0).
- The provider CLIs you want to use (for example Claude Code or Codex), installed and signed
  in on the server as the same user that runs Synara.
- The Synara app on your iPhone or iPad, signed in to the Synara account you link the server to.

## 1. Install the CLI

```sh
node --version   # v24.x
npm install -g @synara/cli
```

## 2. Link the server to your account

```sh
synara auth --device-code
```

Leave the command running. On another computer, sign in to the Synara desktop app with the
account your iPhone uses. Go to **Settings → Connections → Devices → SSH → Enter a code**.
Enter the eight characters printed by the server and select **Approve**. Only approve a code
you requested on a machine you control.

Wait for `Linked this host` in the terminal before pairing a remote device. This links the
host without requiring a browser or an authorized remote session on the VPS. If an older CLI
also prints an account API URL ending in `/link`, use the desktop app instead.
`synara auth logout` deregisters the host.

## 3. Start the server

The server has to stay running for agents to work and for the phone to connect. On the
command-line server, remote connections are opt-in:

```sh
SYNARA_REMOTE_CONNECTIONS=1 synara --no-browser
```

Keep the default `127.0.0.1` address. The phone connects through the tunnel, not to this port,
and binding a public address requires `--auth-token`. You can link the server (step 2) before
or after it starts; a running server picks up the link without a restart.

To keep the server running after you log out, use a systemd user service, for example
`~/.config/systemd/user/synara.service`:

```ini
[Unit]
Description=Synara server
After=network-online.target

[Service]
Environment=SYNARA_REMOTE_CONNECTIONS=1
# Directories containing node, synara and your provider CLIs (check with `command -v`).
Environment=PATH=/usr/local/bin:/usr/bin:/bin
ExecStart=/usr/bin/env synara --no-browser
Restart=on-failure

[Install]
WantedBy=default.target
```

```sh
systemctl --user daemon-reload
systemctl --user enable --now synara
sudo loginctl enable-linger "$USER"   # keep user services running without a login session
journalctl --user -u synara -f        # follow the server log
```

## 4. Pair your iPhone

With the server running, on the server:

```sh
synara remote code
```

It prints a QR code, a pairing code such as `ABCD-2345`, the server's fingerprint and a
`synara://connect` link, then waits. In the Synara app, open **Connect a Computer** and scan
the QR code, or choose **Pair with Code** and type the code. Check that the fingerprint the
app shows matches the one in the terminal before you continue. A device signed in to the same
account joins right away, and the command prints `… is now connected to this host.`

- The code works once and expires after nine minutes. Ctrl-C stops waiting; the code stays
  valid until it expires.
- `--no-qr` leaves out the QR code, which is also left out when the output is not a terminal.
  `--no-wait` exits after printing.
- If the device cannot be approved automatically (for example, an older app version), the
  command prints the device's key and the exact commands to approve or reject it. Approve
  only a device you recognize.
- A new code withdraws requests that are still waiting for approval, so `synara remote code`
  refuses to run while one is waiting and prints the commands to approve or reject it first.

Pass the same `--home-dir` to `synara auth`, `synara remote` and the server if you use one.

## 5. Use it

The server appears in the app next to your other computers. Clone or create your repositories
on the server, add them as projects, and start chats; they run on the server with its provider
logins. Agent-controlled browser, previews, Computer Use and device control are unavailable on
remote computers.

## Manage access

```sh
synara remote list                                                   # requests and paired devices
synara remote approve --invite-id INVITE_ID --device-jkt DEVICE_JKT  # approve a waiting request
synara remote reject --invite-id INVITE_ID                           # reject it
```

**Forget This Computer** in the app removes the pairing from that phone. The CLI cannot yet
revoke a single device on the server; `synara auth logout` signs the server out and stops all
of its remote connections.

## Troubleshooting

| Symptom                                                 | Check                                                                                                                                                                                 |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `synara remote code` says remote management was refused | The server runs with `SYNARA_REMOTE_CONNECTIONS=1` under Node 24, `synara status` lists this server as linked, and every command uses the same `--home-dir`. Then restart the server. |
| `synara remote code` cannot reach the server            | The server is running as the same user, with the same `--home-dir`.                                                                                                                   |
| The app does not accept the code                        | The app and the server are signed in to the same account, and the code has not expired or been used. Run `synara remote code` again for a new one.                                    |
| The server shows as offline in the app                  | The server process is running and has outbound HTTPS. `journalctl --user -u synara` shows connectivity errors.                                                                        |
