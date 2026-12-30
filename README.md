<img src="icon.png" width="96" alt="Jump Start">

# Jump Start for Unraid

Gets Docker containers going again when Docker itself does not.

When a VPN container restarts, the apps that use its network are cut off. They keep running, they can even stay healthy, and nothing tells you. Jump Start sees that they are no longer in the same network and restarts them, once the VPN container is up and healthy.

Related: [Lookout](https://github.com/luuvasara/unraid-lookout) explains the errors in your logs, [Timetable](https://github.com/luuvasara/unraid-timetable) shows which scheduled jobs run when.

![The Containers tab](docs/screenshots/containers.png)

## What it does

| A container | Jump Start |
|---|---|
| is cut off, because the container whose network it uses restarted | restarts it |
| is cut off, because an update replaced that container | creates it again from its Unraid template, with the same settings |
| is cut off and has no Unraid template, for example in a Compose stack | tells you after 5 minutes, and what to do |
| could not start, because an update replaced the container whose network it uses | creates it again and starts it, up to 7 days later |
| stays unhealthy for 5 minutes | tells you, or restarts it if you choose so for that container, at most 3 times in an hour and 3 times in a row |
| was stopped by you or another program | leaves it stopped |

When a container has to be created again, the new one is made first, from the image that is already there. The old one is removed only after that worked, so a template that no longer works does not cost you the container.

Unhealthy containers are not all restarted by default: a database that repairs itself can be unhealthy for a while, and a restart makes that worse.

Nothing is restarted while Appdata Backup runs. Jump Start waits for messages from Docker instead of asking again and again. There is one exception: Docker sends no message when it refuses to start a container, so while a stopped container has lost the one whose network it uses, Jump Start asks once a minute. It writes to the flash drive only when you save settings.

## The tabs

Settings, Jump Start:

- **Containers**: each container with its health, whose network it uses, whether it is connected, and what to do when it is not.
- **Settings**: what to do by default, and how long to wait. Each setting says why and gives an example.
- **History**: what was restarted, when and why.
- **Timeline**: how this gap in Docker came about, from the first request in 2016 until now, with sources.

![The Settings tab](docs/screenshots/settings.png)

![The History tab](docs/screenshots/history.png)

The screenshots show example data.

## Install

Unraid 7.3.6 or later. In the Plugins tab, Install Plugin:

```
https://raw.githubusercontent.com/luuvasara/unraid-jumpstart/main/unraid-jumpstart.plg
```

## Support

Questions and bugs: [GitHub issues](https://github.com/luuvasara/unraid-jumpstart/issues).

## Licence

GPL-2.0, see [LICENSE](LICENSE).
