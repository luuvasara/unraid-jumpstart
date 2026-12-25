# Changelog

Copied by the build from the <CHANGES> block of unraid-jumpstart.plg; edit the .plg, not this file.

## 2026.12.25b
- The settings have a tab of their own, and each tab saves only what it shows.
- Shorter texts on all tabs, and a description on the Plugins page.

## 2026.12.25a
- First version. Containers that use the network of another container (for example apps behind a VPN container) are restarted when that container restarted and left them without a connection. This is on by default, and can be changed for all containers or for each one.
- Containers that stay unhealthy: you are told after 5 minutes. For the containers you choose, Jump Start restarts them instead, at most 3 times in 60 minutes.
- A container that you or another program stopped stays stopped. Nothing is restarted while Appdata Backup runs.
- History tab: what was done, when and why. Timeline tab: why Docker does not do this itself, with sources.
