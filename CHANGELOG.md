# Changelog

What changed in each release of Messages, newest first. A version is `extension.json`'s `version`, `major.minor` as
the tower reads it, and each is tagged `v<version>`, the tag's message carrying its section below. How to cut one:
[the release skill](.claude/skills/release/SKILL.md).

## [Unreleased]

## [1.1] - 2026-12-14

### Added
- Workers on Codex take messages and send them. Codex loads no plugin the tower names, so a message to a Codex worker
  waits in the system stream `queue` and the tower types it into the worker's composer (`tower/submit/at-prompt`,
  signed by the sender's session) once it sits at its prompt with nothing typed there, one at a time. A Codex
  worker's brief names `tower x messages send <CALLSIGN> --text '…'` for sending. Claude's SendMessage to a Codex
  worker's callsign goes through the tower as it does to opencode.

## [1.0] - 2026-11-18

### Added
- Messages as a repository of its own, imported from the tower fork's bundled `extensions/messages`: `messages/send`
  (`tower x messages send <CALLSIGN>`), the `sent` fact, opencode's `SendMessage` tool and inbox, and Claude's inbox
  and SendMessage through the tower.
- Its plugins run the `tower` command from the session's PATH, since they no longer live in the tower's checkout.

[Unreleased]: https://github.com/agencyenterprise/tower-extension-messages/compare/v1.1...HEAD
[1.1]: https://github.com/agencyenterprise/tower-extension-messages/releases/tag/v1.1
[1.0]: https://github.com/agencyenterprise/tower-extension-messages/releases/tag/v1.0
