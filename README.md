# Jump Start

An Unraid plugin that gets Docker containers going again when Docker itself does not.

- **Lost network.** A container that uses the network of another container, for example an app behind a VPN container, is cut off when that other container restarts. It keeps running and can even stay healthy. Jump Start sees that the two are no longer in the same network and restarts the one that was left behind, once the other one is up and healthy.
- **Unhealthy.** Docker shows that a health check fails and does nothing. Jump Start tells you when a container stays unhealthy, and restarts it if you choose so for that container, at most 3 times in an hour. Restarting all of them would be wrong: a database that repairs itself can be unhealthy for a while.

A container that you or another program stopped stays stopped. Nothing is restarted while Appdata Backup runs. Jump Start waits for messages of Docker and does not poll, and it writes to the flash drive only when you save settings.

Settings, Jump Start shows each container, what was done and why, and a timeline of how this gap in Docker came about, with sources.

Needs Unraid 7.3.6 or newer.

## Licence

GPL, version 2. See [LICENSE](LICENSE).
