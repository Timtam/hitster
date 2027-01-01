# Hitster Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

-   added game statistics: per-user and per-player stats pages in the client, hit-level stats shown on the hit page, backed by new stats tables/endpoints that record results as games are played
-   the hit editor can now play the currently downloaded audio of a hit, making it easier to verify the download and pick a fitting playback offset
-   [added confirmation popup when deleting a hit (#44)](https://github.com/Timtam/hitster/issues/44)
-   [added issue system for hits (#47)](https://github.com/Timtam/hitster/issues/47)
    -   new permissions (use hitster-cli to manage permissions):
        -   WRITE_ISSUES: allows to create new issues, dfault permissions for every user, even virtual ones
        -   DELETE_ISSUES: allows to delete issues, not set by default, needs to be assigned manually
        -   READ_ISSUES: allows to read existing issues, not assigned by default, needs to be assigned manually
    -   allow to read and edit issues on hits page if permissions are set
    -   allow to create issues from hits page and within a game if permissions are set
    -   filter hits with issues within the hits browser if permissions are set
    -   automatically generate issues if a hit cannot be downloaded, making it easier to detect failing hit downloads
    -   when hits are played in games, automatically run a background check wether the hit is still available or not, and generate issues if the hit isn't available anymore

### Changed

-   [added missing labels to controls on hit creation page (#49)](https://github.com/Timtam/hitster/issues/49)
-   [prevent alt + shift + n from creating new tabs in Google Chrome while on game screen (#59)](https://github.com/Timtam/hitster/issues/50)
-   [changed pack filter in hits browser to allow filtering for hits without any assigned packs (#48)](https://github.com/Timtam/hitster/issues/48)
-   [reworked authentification workflow to keep old tokens around for as long as they can still be used to refresh, which hopefully fixes double-authentification errors (#46)](https://github.com/Timtam/hitster/issues/46)
-   player hits and tokens are no longer wiped at the end of a game; the final scoreboard now stays visible in the lobby until the next game is started
-   reworked hit search to match query words as substrings, so partial and infix queries now match (e.g. "westernhagen" finds "Marius Müller-Westernhagen" and "bangar" finds "Bangaranga")
-   major refactoring to fix linting errors and harden server against crashes
-   update Rust to v1.101
-   updated bgutil-pot-provider to 2.0.2, which fixes a remote code execution vulnerability (GHSA-qpv9-8xfj-xx9m) and makes the provider listen on localhost only

### Fixed

-   changed yt-dlp extractor args (dropped the `mweb` player client, added `web_safari`) to reduce "sign in to confirm you're not a bot" and HTTP 403 download failures
-   retry sporadic yt-dlp failures (bot detection / rate limiting) for both downloads and availability checks, rotating the player client and pausing between up to 4 attempts, so transient blocks no longer cause spurious download issues or wrong availability results; genuinely unavailable videos still resolve immediately
-   fixed end-of-game scoreboard showing 0 hits/tokens for some players when their state was reset before the snapshot could be taken
-   the bundled YouTube PO token provider kept crashing with "address already in use" when several Hitster containers shared one network namespace (e.g. behind the same VPN container), leaving yt-dlp to use another instance's provider; its port can now be set per container via the new POT_PROVIDER_PORT environment variable
-   fixed games with small packs: starting another game in the same lobby failed with a server error once fewer new hits than players were left, and a player leaving while the last hit of the stack was playing left the game without a hit to play; already played hits are now reused in both cases

## [2025.12.16-1] - 2025-12-16

### Added

-   [added an accessible captcha service to prevent spam (#40)](https://github.com/Timtam/hitster/issues/40)

### Changed

-   Huge efforts have been made to allow hits management while the server is running via a dedicated web interface. This includes the following changes:
    -   [Rewriting the hits format within the codebase from csv to yml for better human readibility and storage. A migration tool as available as hitster-cli migrate. (#33)](https://github.com/Timtam/hitster/issues/33)
    -   [The database file now keeps track of all hits known to the server. (#34)](https://github.com/Timtam/hitster/issues/34)
    -   [Automatically merge hits within the server codebase with the hits stored inside the database. (#35)](https://github.com/Timtam/hitster/issues/35)
    -   [Parallelize and speed up hits processing by running multiple threads for downloading and processing hits in parallel. (#36)](https://github.com/Timtam/hitster/issues/36)
    -   [Introduce a permissions system so that certain users can edit and create hits and packs within the client. Permissions can currently be managed via hitster-cli users. (#37)](https://github.com/Timtam/hitster/issues/37)
    -   [Added client pages for managing hits in the browser. That includes adding/editing/deleting/browsing hits and packs, as well as exporting existing hits in YAML which allows to be easily imported into the codebase. (#38)](https://github.com/Timtam/hitster/issues/38)
-   [game settings can now be accessed by all players, although in read-only mode if you are not the creator of the game (#29)](https://github.com/Timtam/issues/29)
-   [update yt-dlp to the latest version every 12 hours (#41)](https://github.com/Timtam/hitster/issues/41)
-   updated API docs to be more precise
-   updated several Rust crates and JavaScript packages
-   update Node to 24 (LTS)
-   updated to Rust 1.92
-   updated bgutil-pot-provider to 1.2.2

### Fixed

-   [fixed state inconsistencies when kicking a player from a local game (#26)](https://github.com/Timtam/issues/26)

## [2025.7.23-2] - 2025-07-23

Immediate re-release of 2025.7.23-1 due to a typo in hits.

## [2025.7.23-1] - 2025-07-23

### Added

-   [added option to select random packs within the game settings for a totally chaotic and fun gaming experience (#28)](https://github.com/Timtam/hitster/issues/28)

### Fixed

-   [fixed currently playing hits to restart whenever the SFX volume is changed (#30)](https://github.com/Timtam/hitster/issues/30)
-   [fixed html characters in hit data to cause frontend render issues (#31)](https://github.com/Timtam/hitster/issues/31)

### Changed

-   [changed the hits download process to run in the background while already providing a web frontend, allowing the user to monitor the progress. This also introduces features to decide on the hits download method (Docker containers will use yt-dlp by default now) (#27)](https://github.com/Timtam/hitster/issues/27)
-   updated Rust to 1.88
-   updated yt-dlp to 2025.06.30
-   tiny translation changes
-   update dependencies
-   update hits, including two new packs (Movie Soundtracks and Poland)

## [2025.5.3-1] - 2025-05-03

### Added

-   [added various key shortcuts across the entire app (#2)](https://github.com/Timtam/hitster/issues/2)
-   [added a how to play section on the welcome page (#11)](https://github.com/Timtam/hitster/issues/11)
-   [added 'belongs to' field to hits view table (#21)](https://github.com/Timtam/hitster/issues/21)
-   [added confirmation prompt when leaving a game that is currently running (#20)](https://github.com/Timtam/hitster/issues/20)

### Fixed

-   [fixed client not returning to the lobby if the creator of a local game leaves the game (#19)](https://github.com/Timtam/hitster/issues/19)
-   [fixed a server crash when starting a game with too few hits (#18)](https://github.com/Timtam/hitster/issues/18)

### Changed

-   [restyled the slot selector UI to look much nicer for sighted folk (#13)](https://github.com/Timtam/hitster/issues/13)
-   updated Rust to 1.86
-   updated yt-dlp to 2025.03.31
-   updated crates
-   added and fixed some hits
-   [added some debug messages to inspect user authentification issues (#24)](https://github.com/Timtam/hitster/issues/24)

## [2024.12.13-1] - 2024-12-13

### Changed

-   [use ogg instead of mp3 for SFX to change from html5 to webaudio, improving browser compatibility (#12)](https://github.com/Timtam/hitster/issues/12)
-   updated several packages for client and server
-   updated CI pipeline to hopefully address some versioning issues

## [2024.12.11-1] - 2024-12-11

### Added

-   [Add dark mode option (change within settings) (#16)](https://github.com/Timtam/hitster/issues/16)
-   loads of hits (including several japanese anime songs)

### Fixed

-   [kicking a non-existing player from a game no longer crashes the server (#14)](https://github.com/Timtam/hitster/issues/14)

### Changed

-   [Add local player modal no longer requires you to press the "Add" button, you can also just press return within the input box now (#15)](https://github.com/Timtam/hitster/issues/15)
-   [New versioning (mixture of release date and semver) + changelog #17)](https://github.com/Timtam/hitster/issues/17)

[Unreleased]: https://github.com/Timtam/hitster/compare/2025.12.16-1...HEAD

[2025.12.16-1]: https://github.com/Timtam/hitster/compare/2025.7.23-2...2025.12.16-1

[2025.7.23-2]: https://github.com/Timtam/hitster/compare/2025.7.23-1...2025.7.23-2

[2025.7.23-1]: https://github.com/Timtam/hitster/compare/2025.5.3-1...2025.7.23-1

[2025.5.3-1]: https://github.com/Timtam/hitster/compare/2024.12.13-1...2025.5.3-1

[2024.12.13-1]: https://github.com/Timtam/hitster/compare/2024.12.11-1...2024.12.13-1

[2024.12.11-1]: https://github.com/Timtam/hitster/releases/tag/2024.12.11-1
