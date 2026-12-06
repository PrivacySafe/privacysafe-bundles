# Architecture docs

Inbox is a 3NWeb app that sends messages via ASMail messaging protocol, implemented by 3NWeb platform, and provided in capabilities.

["Formats and Processes" docs](./formats-and-processes.md) outline message formats and scenarios.

[Implementation docs](./implementation.md) (should) reflect most notable implementation aspects, reasoning behind, and potential quirks, if such happen.

[Multi-device synchronization](./multi-device-sync.md) — how the copies of the app's data on the user's devices converge, the app's data living in each device's local file system.

[Backup and restore](./backup-and-restore.md) — the archive format, the two modes a restore can follow, and why a restore invents no merge rules of its own but is expressed in the ones synchronization already has; also the automatic backup into the synced storage, from which a new installation restores itself.

[Contact blocking](./contact-blocking.md) — the blacklist belongs to the contacts app; what this one does with it, where mail from a blocked sender is dropped, and why mail received before a blocking is never touched.

[Logging](./logging.md) — one logger for the deno component and the windows, the shape of a line (`HH:MM:SS.mmm X [user] [Scope] message`), the diagnostics switch, and where the lines end up.

[fflate CVE-2026-122146](./security/fflate-cve-2026-122146.md) — how `unzipSync` and `gunzipSync` are kept from allocating whatever size a forged archive declares.

[What a sender, a backup file or a device can make this app do](./security/peer-input-audit-2026-11.md) — the audit of 2026-11-26: the rules for input from senders, archives and phantoms, and where they are checked.
