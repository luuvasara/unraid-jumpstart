# Changelog

Copied by the build from the <CHANGES> block of unraid-jumpstart.plg; edit the .plg, not this file.

## 2026.12.30a
- An update that replaces a VPN container (or any other container whose network others use) no longer leaves the others without a connection. A restart does not help them, so Jump Start creates them again from their Unraid templates, with the same settings, and starts them. The new container is made before the old one is removed.
- The same for a container that Docker refused to start for that reason, for example after a backup. A container that you stopped stays stopped.
- You are told when such a container can't be created again, for example because it belongs to a Compose stack, and what to do. Until now only the Containers tab showed it.

## 2026.12.25c
- A container that stops late, after Docker already reported that it could not be stopped, is started again.
- An unhealthy container is also given up after the set number of restarts in a row, however far apart they are.
- Containers of a parent that restarts every half hour or so are reconnected after 5 minutes at the latest, not after 30.
- Repairs go on when the clock of the server is set back, and a container you stop at that very moment stays stopped.
- You are told when Docker does not answer a stop or a start, and when a container is left stopped because you changed its setting or stopped Jump Start.
- A failed download of an update leaves the installed version running.
- A settings file that can't be read is kept as a copy, and only Apply on the Settings tab writes a new one.
- Smaller fixes: names of containers that use links, containers without a stop timeout, and failed restarts no longer count as restarts.

## 2026.12.25b
- The settings have a tab of their own, and each tab saves only what it shows.
- Shorter texts on all tabs, and a description on the Plugins page.

## 2026.12.25a
- First version. Containers that use the network of another container (for example apps behind a VPN container) are restarted when that container restarted and left them without a connection. This is on by default, and can be changed for all containers or for each one.
- Containers that stay unhealthy: you are told after 5 minutes. For the containers you choose, Jump Start restarts them instead, at most 3 times in 60 minutes.
- A container that you or another program stopped stays stopped. Nothing is restarted while Appdata Backup runs.
- History tab: what was done, when and why. Timeline tab: why Docker does not do this itself, with sources.
