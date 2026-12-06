# Security policy

## Supported versions

Framecast is young, so only the latest release on the `main` branch receives security fixes.

## Reporting a vulnerability

**Please don't open a public issue for security problems.**

Report them privately through [GitHub's security advisories](https://github.com/nikasakandelidze/framecast/security/advisories/new). Include:

- what the issue is and what an attacker could do with it,
- steps to reproduce, or a proof of concept,
- your OS, browser and Framecast version or commit.

You should get a reply within a week. Once the issue is confirmed, we'll work on a fix, agree on a disclosure date with you, and credit you in the release notes unless you'd rather stay anonymous.

## Security model

Framecast is a local, single-user app with no authentication. It's designed to be reachable only from your own machine:

- The server listens on `127.0.0.1` by default (`HOST`).
- It rejects requests whose `Host` header isn't a loopback name (protection against DNS rebinding).
- It rejects browser requests from any origin other than a loopback one (protection against cross-site requests).

Anyone who *can* reach the server can read and change your recordings, and the `set_style` MCP tool can copy an image file from a local path into the wallpaper library. So:

- Don't set `HOST=0.0.0.0` or add hosts to `ALLOWED_HOSTS` on a network you don't trust.
- Only connect MCP clients you trust to the `framecast` server.

Reports that show a way around these protections are very welcome.
