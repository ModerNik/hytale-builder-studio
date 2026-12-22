# Security Policy

## Supported versions

Security fixes ship in the latest release of Hytale Builder Studio. Until 1.0.0 that is the newest 0.x pre-release.

| Version        | Supported                                |
| -------------- | ---------------------------------------- |
| Latest release | Yes                                      |
| Older releases | No — please update to the latest release |

## Reporting a vulnerability

Please **do not** report security vulnerabilities through public GitHub issues.

Instead, report them privately using GitHub's private vulnerability reporting:

- Open a [GitHub Security Advisory](https://github.com/ModerNik/hytale-builder-studio/security/advisories/new) on this repository.

Please include as much detail as possible to help reproduce and assess the issue:

- Affected Hytale Builder Studio version and Windows version
- Steps to reproduce or a minimal proof of concept
- Potential impact (for example, arbitrary file write, credential exposure, command injection, or sandbox escape)

We will acknowledge receipt and work with you on a fix and coordinated disclosure.

## Security model overview

Hytale Builder Studio is designed around the following local safety boundaries:

- **API keys:** Anthropic API keys for the embedded Claude assistant are encrypted with Windows DPAPI via Electron's `safeStorage` in a separate file, never stored in `settings.json`, and never logged.
- **Local MCP server:** The external-agent MCP server (`http://127.0.0.1:7342/mcp`) binds to loopback only and rejects requests with an `Origin` header or non-loopback `Host` header so web pages cannot reach it.
- **Read-only Hytale world data:** The Location world map only reads `.region.bin` chunk files, world `config.json` and player files. The only write into a save is an exported prefab in its `prefabs/` folder, and only when you choose World Save export.
- **Electron hardening:** Packaged builds enable ASAR integrity validation and disable `RunAsNode`, `NODE_OPTIONS`, and Node CLI inspect arguments via Electron fuses.
- **Checksum-verified runtimes:** Managed build engine and portable Git downloads are verified against pinned SHA-256 digests and exact byte sizes before extraction.
