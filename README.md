# App Shelves

App Shelves is a GNOME Shell extension that provides a vertical application
overview made from GNOME app folders. App folders are always expanded as
shelves, so every app remains visible at once instead of being hidden behind
a folder icon.

This is a separate fork of
[Vertical App Grid](https://github.com/lublst/gnome-vertical-app-grid) by
Lukas Bleisteiner. It is distributed under **GPL-3.0-or-later**.

![App Shelves screenshot](assets/app_shelves_snapshot.png)

## Features

- Turns the horizontal application grid into a vertical grid.
- Keeps app folders permanently expanded as shelves.
- Shows every app in the configured folders without opening or closing folders.
- Displays apps that do not belong to a folder under **Other Apps**.
- Supports inline shelf renaming.
- Supports drag-and-drop between shelves.
- Supports reordering apps within a shelf.
- Can hide favorite/pinned apps from the grid.
- Can sort apps by usage or alphabetically.
- Configurable number of columns, icon size, icon spacing, labels, and scrolling.
- Uses GNOME's app-folder settings, so app moves update the folder configuration.

## Fork and compatibility

App Shelves keeps the useful ideas of the upstream Vertical App Grid and adds
its own identity and shelf terminology. Notable differences include:

- App folders are always expanded.
- Every app is visible at once.
- Shelf names can be renamed inline.
- Apps can be dragged between shelves and reordered within a shelf.
- Shelf behavior and layout are adapted for an overview with no collapsed folders.

App Shelves uses the UUID `app-shelves@mariorobertofortunato.com`, the settings
schema `org.gnome.shell.extensions.app-shelves`, and a separate
`/org/gnome/shell/extensions/app-shelves/` settings path. It can therefore be
installed alongside the original extension without sharing settings or a UUID.
App Shelves has no shared D-Bus name with the original.

The current metadata declares support for GNOME Shell 48 through 51.

## Requirements

- GNOME Shell 48, 49, 50, or 51.
- GNOME app folders configured through **GNOME Settings** or another compatible
  app-folder settings tool.
- A package archive or a local build of this repository.

## Installation

### GNOME Extensions website

When an App Shelves package is published on
[GNOME Extensions](https://extensions.gnome.org/), install it from the extension
page and enable it in the GNOME Extensions application.

### Install the latest packaged release

Download a release package ending in
`app-shelves@mariorobertofortunato.com.shell-extension.zip`, then install it
from a terminal:

```bash
gnome-extensions install --force app-shelves@mariorobertofortunato.com.shell-extension.zip
```

Log out and back in if GNOME Shell does not load the extension automatically.
The `--force` option replaces an existing installation of App Shelves, but it
does not replace the original Vertical App Grid extension.

### Install from source

The repository includes an installer script that compiles the gettext catalogs
and creates or installs the extension package.

```bash
git clone https://github.com/mariorobertofortunato/app-shelves.git
cd app-shelves
./install.sh --bundle
gnome-extensions install --force app-shelves@mariorobertofortunato.com.zip
```

To install directly without keeping a ZIP:

```bash
./install.sh
```

## Building

The build script requires:

- Bash
- `zip`
- `gettext` / `msgfmt`
- `gnome-extensions`

Create the repository-style ZIP used by the installer:

```bash
./install.sh --bundle
```

Create a package with the GNOME packaging tool:

```bash
cd src
gnome-extensions pack \
  --force \
  --out-dir .. \
  --extra-source=appDisplay.js \
  --extra-source=prefs.ui .
```

The package is created as
`../app-shelves@mariorobertofortunato.com.shell-extension.zip`.

Before packaging, the GSettings XML can be validated with:

```bash
cd src
glib-compile-schemas --strict --dry-run schemas/
```

## Configuration

Open the GNOME Extensions application and select **App Shelves** to change:

- App sorting
- Favorite visibility
- App labels
- Smooth scrolling
- Number of columns
- Icon size
- Icon spacing

Shelf names are created from the names of GNOME app folders. A configured
folder can be renamed inline in the app overview. Renaming does not require
editing GSettings by hand.

To move an app, drag it onto another shelf or between app icons. GNOME app
folder settings are updated through the extension. This operation does not
change the app executable or its desktop entry.

## Uninstallation

Disable or uninstall the extension from the GNOME Extensions application, or
use:

```bash
gnome-extensions uninstall app-shelves@mariorobertofortunato.com
```

Uninstalling App Shelves leaves the separate
`Vertical App Grid` installation and configuration untouched.

## Development

The source layout is:

```text
src/
  appDisplay.js
  extension.js
  metadata.json
  prefs.js
  prefs.ui
  schemas/
  po/
```

Translation sources are stored in `src/po/`. Generated `src/locale/`
directories and compiled `.mo` files are build artifacts.

Use the existing GNOME Shell test environment or a nested GNOME Shell session
to test changes. In particular, verify both drag-and-drop and keyboard
navigation after changing [appDisplay.js](src/appDisplay.js), and verify
preferences bindings after changing [prefs.js](src/prefs.js) or
[prefs.ui](src/prefs.ui).

## License

App Shelves is licensed under **GPL-3.0-or-later**.

The original work is
[Vertical App Grid](https://github.com/lublst/gnome-vertical-app-grid) by
Lukas Bleisteiner. The full license text is in [LICENSE](LICENSE).

## Links

- [App Shelves repository](https://github.com/mariorobertofortunato/app-shelves)
- [Original Vertical App Grid repository](https://github.com/lublst/gnome-vertical-app-grid)
