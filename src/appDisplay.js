import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as AppDisplay from 'resource:///org/gnome/shell/ui/appDisplay.js';
import * as AppFavorites from 'resource:///org/gnome/shell/ui/appFavorites.js';
import * as ParentalControlsManager from 'resource:///org/gnome/shell/misc/parentalControlsManager.js';

import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';
import { SIDE_CONTROLS_ANIMATION_TIME } from 'resource:///org/gnome/shell/ui/overviewControls.js';

function easeOutCubic(t) {
  return (--t) * t * t + 1;
}

export const VerticalAppDisplay = GObject.registerClass(
class VerticalAppDisplay extends St.Widget {
  _init(settings) {
    this._settings = settings;
    this._laters = global.compositor.get_laters();
    this._folderSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.app-folders' });
    this._folderSettingsById = new Map();
    this._sections = [];
    this._navIcons = [];
    this._dragInProgress = false;
    this._redisplayPending = false;
    this._pendingDrop = null;
    this._dragEndLater = 0;
    this._bottomPadding = null;
    this._dragMonitor = null;
    this._dragScrollLater = 0;

    super._init({
      layout_manager: new Clutter.BinLayout(),
      can_focus: true,
      reactive: true
    });

    this._scrollView = new VerticalScrollView(settings);
    this.add_child(this._scrollView);

    this._appSystem = Shell.AppSystem.get_default();
    this._appUsage = Shell.AppUsage.get_default();
    this._appFavorites = AppFavorites.getAppFavorites();
    this._parentalControls = ParentalControlsManager.getDefault();
    this._overview = Main.overview;

    this._syncFolderSettings();
    this._connectSignals();
    this._addAppIcons();
  }

  _connectSignals() {
    // Redisplay the app grid when an app was installed or removed
    this._appSystem.connectObject('installed-changed', () => {
      this._redisplay();
    }, this);

    this._folderSettings.connectObject('changed::folder-children', () => {
      this._syncFolderSettings();
      this._redisplay();
    }, this);

    // Redisplay when favorites change
    this._appFavorites.connectObject('changed', () => {
      this._redisplay();
    }, this);

    // Redisplay when parental controls change
    this._parentalControls.connectObject('app-filter-changed', () => {
      this._redisplay();
    }, this);

    // Reset scroll when the overview is hidden
    this._overview.connectObject('hidden', () => {
      this._cancelRenames();
      this._scrollView.scrollTo(0, false);
    }, this);

    this._overview.connectObject('hiding', () => {
      this._cancelRenames();
    }, this);

    this._overview.connectObject(
      'item-drag-begin', () => {
        this._dragInProgress = true;
        this._startDragMonitor();
      },
      'item-drag-end', () => {
        this._dragInProgress = false;
        this._stopDragMonitor();
        this._scheduleDragEndWork();
      },
      'item-drag-cancelled', () => {
        this._dragInProgress = false;
        this._stopDragMonitor();
        this._pendingDrop = null;
        this._redisplayPending = false;

        if (this._dragEndLater) {
          this._laters.remove(this._dragEndLater);
          this._dragEndLater = 0;
        }
      },
      this
    );

    // Update layout when settings change
    this._settings.connectObject('changed', (_, key) => {
      switch (key) {
        case 'app-sorting':
        case 'columns':
        case 'hide-favorites':
        case 'icon-size':
        case 'icon-spacing':
        case 'show-labels':
          return this._redisplay();
      }
    }, this);
  }

  _syncFolderSettings() {
    const folderIds = this._folderSettings.get_strv('folder-children');
    const folderIdSet = new Set(folderIds);

    for (const [id, settings] of this._folderSettingsById) {
      if (!folderIdSet.has(id)) {
        settings.disconnectObject(this);
        this._folderSettingsById.delete(id);
      }
    }

    for (const id of folderIds) {
      if (this._folderSettingsById.has(id)) {
        continue;
      }

      const settings = new Gio.Settings({
        schema_id: 'org.gnome.desktop.app-folders.folder',
        path: `${this._folderSettings.path}folders/${id}/`
      });

      settings.connectObject('changed', () => {
        this._redisplay();
      }, this);

      this._folderSettingsById.set(id, settings);
    }
  }

  _addAppIcons() {
    const iconSize = this._settings.get_int('icon-size');
    const showLabels = this._settings.get_boolean('show-labels');
    const apps = [];

    this._loadApps().forEach(appInfo => {
      const id = appInfo.get_id();
      const app = this._appSystem.lookup_app(id);

      if (app) {
        const categories = appInfo.get_categories();
        apps.push({
          id,
          app,
          categories: categories ? categories.split(';') : []
        });
      }
    });

    const hideFavorites = this._settings.get_boolean('hide-favorites');
    const favoriteApps = hideFavorites
      ? []
      : apps.filter(app => this._appFavorites.isFavorite(app.id));
    const favoriteAppIds = new Set(favoriteApps.map(app => app.id));

    const folders = this._folderSettings.get_strv('folder-children')
      .map(id => {
        const settings = this._folderSettingsById.get(id);

        if (!settings) {
          return null;
        }

        return {
          id,
          settings,
          name: this._getFolderName(settings),
          appIds: settings.get_strv('apps'),
          categories: settings.get_strv('categories'),
          excludedApps: settings.get_strv('excluded-apps')
        };
      })
      .filter(folder => folder !== null)
      .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));

    const assignedApps = new Set(favoriteAppIds);
    const sections = [];

    if (favoriteApps.length > 0) {
      sections.push({
        name: _('Favorites'),
        entries: favoriteApps,
        icons: [],
        isFavorites: true
      });
    }

    sections.push(...folders.map(folder => {
      const entries = [];

      apps.forEach(app => {
        if (assignedApps.has(app.id) || folder.excludedApps.includes(app.id)) {
          return;
        }

        const matchesFolder = folder.appIds.includes(app.id) ||
          app.categories.some(category => folder.categories.includes(category));

        if (matchesFolder) {
          assignedApps.add(app.id);
          entries.push(app);
        }
      });

      return {
        id: folder.id,
        settings: folder.settings,
        name: folder.name,
        entries,
        icons: [],
        isOther: false
      };
    }));

    sections.push({
      name: _('Other Apps'),
      entries: apps.filter(app =>
        !favoriteAppIds.has(app.id) && !assignedApps.has(app.id)),
      icons: [],
      isOther: true
    });

    sections.forEach(section => {
      section.icons = section.entries.map(entry =>
        this._createAppIcon(entry.app, iconSize, showLabels, section));
    });

    const visibleSections = sections.filter(section => section.icons.length > 0);
    const hideOtherLabel = visibleSections.length === 1 && visibleSections[0].isOther;

    visibleSections.forEach(section => {
      const layout = new VerticalLayout(this._settings);
      const view = new St.Viewport({ layout_manager: layout });
      section.icons.forEach(icon => view.add_child(icon));
      const label = section.isOther && hideOtherLabel
        ? null
        : new St.Label({
          style_class: 'search-statustext',
          reactive: true,
          can_focus: true,
          text: section.name
        });
      const dropDelegate = this._createSectionDropDelegate(section);

      view._delegate = dropDelegate;
      if (label) {
        label._delegate = dropDelegate;
      }

      label?.connect('button-press-event', (_actor, event) => {
        if (event.get_button() === Clutter.BUTTON_PRIMARY) {
          this._beginRename(section);
          return Clutter.EVENT_STOP;
        }

        return Clutter.EVENT_PROPAGATE;
      });

      if (label) {
        this._scrollView.add_child(label);
      }

      this._scrollView.add_child(view);
      this._sections.push(section);
      section.label = label;
      section.title = label;
      section.view = view;
      section.layout = layout;
    });

    this._bottomPadding = new St.Widget({
      height: this._settings.get_int('icon-spacing') * 2
    });
    this._scrollView.add_child(this._bottomPadding);

    this._navIcons = this._sections.flatMap(section => section.icons);
    this._updateLabelMargins();
  }

  _createAppIcon(app, iconSize, showLabels, section) {
    const appIcon = new AppDisplay.AppIcon(app, {
      isDraggable: !section.isFavorites,
      showLabel: showLabels
    });

    appIcon._gridSection = section;
    appIcon.handleDragOver = (source, _actor, x, y) =>
      this._handleIconDragOver(appIcon, source, x, y);
    appIcon.acceptDrop = (source, _actor, x, y) =>
      this._acceptIconDrop(section, appIcon, source, x, y);
    appIcon.icon.setIconSize(iconSize);

    return appIcon;
  }

  _createSectionDropDelegate(section) {
    return {
      handleDragOver: source => !section.isFavorites && this._canMoveApp(source)
        ? DND.DragMotionResult.MOVE_DROP
        : DND.DragMotionResult.NO_DROP,
      acceptDrop: source => {
        if (section.isFavorites || !this._canMoveApp(source)) {
          return false;
        }

        return this._queueAppMove(source, section);
      }
    };
  }

  _startDragMonitor() {
    if (this._dragMonitor) {
      return;
    }

    this._dragMonitor = {
      dragMotion: dragEvent => {
        const [, y] = this._scrollView.get_transformed_position();
        const [, height] = this._scrollView.get_transformed_size();
        const edgeSize = 96;
        let delta = 0;

        if (dragEvent.y < y + edgeSize) {
          delta = -height / 12;
        } else if (dragEvent.y > y + height - edgeSize) {
          delta = height / 12;
        }

        if (delta !== 0) {
          this._scrollView.scrollTo(this._scrollView.scroll + delta);
        }

        return DND.DragMotionResult.CONTINUE;
      }
    };

    DND.addDragMonitor(this._dragMonitor);
  }

  _stopDragMonitor() {
    if (!this._dragMonitor) {
      return;
    }

    DND.removeDragMonitor(this._dragMonitor);
    this._dragMonitor = null;
  }

  _canMoveApp(source) {
    return source instanceof AppDisplay.AppIcon &&
      source._gridSection !== undefined;
  }

  _handleIconDragOver(target, source, _x, _y) {
    if (!this._canMoveApp(source) || source === target ||
        target._gridSection.isFavorites) {
      return DND.DragMotionResult.NO_DROP;
    }

    return DND.DragMotionResult.MOVE_DROP;
  }

  _acceptIconDrop(section, target, source, x, y) {
    try {
      if (section.isFavorites || !this._canMoveApp(source) || source === target) {
        return false;
      }

      const insertAfter = y > target.height / 2 || x > target.width / 2;
      return this._queueAppMove(source, section, target, insertAfter);
    } catch {
      return false;
    }
  }

  _queueAppMove(source, targetSection, targetIcon = null, insertAfter = true) {
    if (this._pendingDrop) {
      return false;
    }

    this._pendingDrop = {
      sourceId: source.id,
      targetSectionId: targetSection.isOther ? null : targetSection.id,
      targetIconId: targetIcon?.id ?? null,
      insertAfter
    };

    return true;
  }

  _scheduleDragEndWork() {
    if (!this._pendingDrop && !this._redisplayPending) {
      return;
    }

    if (this._dragEndLater) {
      return;
    }

    this._dragEndLater = this._laters.add(Meta.LaterType.IDLE, () => {
      this._dragEndLater = 0;

      const drop = this._pendingDrop;
      this._pendingDrop = null;

      if (drop) {
        this._moveApp(drop);
      }

      if (this._redisplayPending) {
        this._redisplayPending = false;
        this._redisplay();
      }
    });
  }

  _moveApp(drop) {
    const source = this._navIcons.find(icon => icon.id === drop.sourceId);

    if (!source) {
      return;
    }

    const targetSection = drop.targetSectionId
      ? this._sections.find(section => section.id === drop.targetSectionId)
      : this._sections.find(section => section.isOther);
    const targetIcon = drop.targetIconId
      ? this._navIcons.find(icon => icon.id === drop.targetIconId)
      : null;

    if (!targetSection) {
      return;
    }

    const insertAfter = drop.insertAfter;
    const sourceSection = source._gridSection;
    const sourceIndex = sourceSection.icons.indexOf(source);

    if (sourceIndex === -1) {
      return;
    }

    if (sourceSection === targetSection) {
      if (sourceSection.isOther && targetIcon && source !== targetIcon) {
        this._createFolder([targetIcon.id, source.id]);
        return;
      }

      let targetIndex = targetIcon
        ? targetSection.icons.indexOf(targetIcon) + (insertAfter ? 1 : 0)
        : targetSection.icons.length;

      if (targetIcon === source) {
        return;
      }

      sourceSection.icons.splice(sourceIndex, 1);
      if (sourceIndex < targetIndex) {
        targetIndex--;
      }
      sourceSection.icons.splice(targetIndex, 0, source);
      sourceSection.view.set_child_at_index(source, targetIndex);
      this._syncNavIcons();

      return;
    }

    const appId = source.id;
    const appCategories = source.app.get_app_info().get_categories()?.split(';') ?? [];

    for (const [folderId, settings] of this._folderSettingsById) {
      try {
        const currentApps = settings.get_strv('apps');
        const currentExcludedApps = settings.get_strv('excluded-apps');
        const folderApps = currentApps.filter(id => id !== appId);
        const excludedApps = currentExcludedApps.filter(id => id !== appId);
        const categories = settings.get_strv('categories');
        const isTargetFolder = !targetSection.isOther && folderId === targetSection.id;

        if (!isTargetFolder && categories.some(category => appCategories.includes(category))) {
          excludedApps.push(appId);
        }

        if (isTargetFolder) {
          folderApps.push(appId);
        }

        if (folderApps.some((id, index) => id !== currentApps[index]) ||
            folderApps.length !== currentApps.length) {
          settings.set_strv('apps', folderApps);
        }

        if (excludedApps.some((id, index) => id !== currentExcludedApps[index]) ||
            excludedApps.length !== currentExcludedApps.length) {
          settings.set_strv('excluded-apps', excludedApps);
        }
      } catch {
      }
    }
  }

  _createFolder(appIds) {
    const id = GLib.uuid_string_random();
    const settings = new Gio.Settings({
      schema_id: 'org.gnome.desktop.app-folders.folder',
      path: `${this._folderSettings.path}folders/${id}/`
    });
    const apps = appIds.map(appId => this._appSystem.lookup_app(appId))
      .filter(app => app !== null);
    let name = this._findBestFolderName(apps);

    if (!name) {
      name = _('Unnamed Folder');
    }

    settings.set_string('name', name);
    settings.set_boolean('translate', false);
    settings.set_strv('apps', appIds);
    settings.set_strv('categories', []);
    settings.set_strv('excluded-apps', []);

    this._folderSettingsById.set(id, settings);

    const folders = this._folderSettings.get_strv('folder-children');
    folders.push(id);
    this._folderSettings.set_strv('folder-children', folders);
  }

  _findBestFolderName(apps) {
    const categoryCounter = {};
    const commonCategories = [];

    apps.reduce((categories, app) => {
      const appInfo = app.get_app_info();
      const categoriesStr = appInfo.get_categories();

      if (!categoriesStr) {
        return categories;
      }

      categoriesStr.split(';').forEach(category => {
        categoryCounter[category] = (categoryCounter[category] ?? 0) + 1;

        if (category.length > 0 &&
            categoryCounter[category] === apps.length &&
            !categories.includes(category)) {
          categories.push(category);
        }
      });

      return categories;
    }, commonCategories);

    for (const category of commonCategories) {
      const translated = Shell.util_get_translated_folder_name(
        `${category}.directory`
      );

      if (translated !== null) {
        return translated;
      }
    }

    return null;
  }

  _syncNavIcons() {
    this._navIcons = this._sections.flatMap(section => section.icons);
  }

  _beginRename(section) {
    if (section.isOther || section.isFavorites || !section.label || section.editing) {
      return;
    }

    let entry = section.entry;

    if (!entry) {
      entry = new St.Entry({
        style_class: 'search-statustext',
        text: section.name,
        can_focus: true,
        reactive: true,
        x_expand: true
      });

      entry.set_style(section.label.get_style());
      section.view.get_parent().insert_child_above(entry, section.label);

      section.entryKeyPressId = entry.clutter_text.connect('key-press-event', (_actor, event) => {
        const key = event.get_key_symbol();

        if (key === Clutter.KEY_Return || key === Clutter.KEY_KP_Enter) {
          this._finishRename(section, true, true);
          return Clutter.EVENT_STOP;
        }

        if (key === Clutter.KEY_Escape) {
          this._finishRename(section, false, true);
          return Clutter.EVENT_STOP;
        }

        return Clutter.EVENT_PROPAGATE;
      });

      section.entryActivateId = entry.clutter_text.connect('activate', () => {
        this._finishRename(section, true);
      });

      section.entry = entry;
      entry.hide();
    } else {
      entry.text = section.name;
    }

    section.editing = true;
    section.label.hide();
    entry.show();
    entry.grab_key_focus();
    entry.clutter_text.set_selection(0, -1);
  }

  _finishRename(section, save, restoreFocus = false) {
    if (!section.entry || !section.editing) {
      return;
    }

    const entry = section.entry;
    const name = entry.get_text().trim();

    section.editing = false;
    entry.hide();
    section.label?.show();

    if (save && name.length > 0 && name !== section.name) {
      try {
        section.settings.set_string('name', name);
        section.settings.set_boolean('translate', false);
      } catch {
      }
      this._redisplay();
    }
  }

  _cancelRenames() {
    this._sections.forEach(section => this._finishRename(section, false));
  }

  _getFolderName(settings) {
    const name = settings.get_string('name');

    if (settings.get_boolean('translate')) {
      try {
        const translated = Shell.util_get_translated_folder_name(name);

        if (translated !== null) {
          return translated;
        }
      } catch { }
    }

    return name;
  }

  _loadApps() {
    const installedApps = this._appSystem.get_installed();
    const apps = [];
    const hideFavorites = this._settings.get_boolean('hide-favorites');

    installedApps.forEach(appInfo => { try {
      const appId = appInfo.get_id();

      if ((!hideFavorites || !this._appFavorites.isFavorite(appId)) &&
          this._parentalControls.shouldShowApp(appInfo)) {
        apps.push(appInfo);
      }
    } catch { } });

    const appSorting = this._settings.get_string('app-sorting');

    apps.sort((a, b) => {
      if (appSorting === 'usage') {
        return this._appUsage.compare(a.get_id(), b.get_id()) ?? 0;
      }

      return a.get_name().toLowerCase().localeCompare(b.get_name().toLowerCase());
    });

    return apps;
  }

  _redisplay() {
    if (this._dragInProgress) {
      this._redisplayPending = true;
      return;
    }

    const rebuild = () => {
      if (this._dragInProgress) {
        this._redisplayPending = true;
        return;
      }

      if (this._redisplayLater) {
        return;
      }

      this._redisplayLater = this._laters.add(Meta.LaterType.IDLE, () => {
        this._redisplayLater = 0;

        if (this._dragInProgress) {
          this._redisplayPending = true;
          return;
        }

        this._destroySections();
        this._addAppIcons();

        if (this._scrollView.opacity < 255) {
          this._animateRedisplay();
        }
      });
    };

    this._animateRedisplay(rebuild);
  }

  _destroySections() {
    for (const section of this._sections) {
      this._finishRename(section, false);
      section.layout.destroy();
      section.view.destroy_all_children();
      section.view.destroy();
      section.label?.destroy();

      if (section.entry) {
        section.entry.hide();
        section.entry.destroy();
        section.entry = null;
      }
    }

    if (this._bottomPadding) {
      this._bottomPadding.destroy();
      this._bottomPadding = null;
    }

    this._sections = [];
    this._navIcons = [];
  }

  _animateRedisplay(onComplete) {
    this._scrollView.ease({
      onComplete,
      opacity: onComplete ? 0 : 255,
      duration: SIDE_CONTROLS_ANIMATION_TIME,
      mode: Clutter.AnimationMode.EASE_OUT_QUAD
    });
  }

  _updateLabelMargins() {
    const spacing = this._settings.get_int('icon-spacing');

    let headerIndex = 0;

    this._sections.forEach(section => {
      if (!section.label) {
        return;
      }

      const topMargin = headerIndex === 0 ? 0 : spacing * 2;
      section.label.set_style(`margin: ${topMargin}px 0 ${spacing}px 0;`);
      headerIndex++;
    });
  }

  vfunc_key_press_event(event) {
    const key = event.get_key_symbol();
    const focused = global.stage.get_key_focus();

    if (key === Clutter.KEY_Escape) {
      return Clutter.EVENT_PROPAGATE;
    }

    // Keyboard scroll
    const adjustment = this._scrollView.vadjustment;
    const pageSize = adjustment.page_size;

    const scroll = {
      [Clutter.KEY_Home]: 0,
      [Clutter.KEY_End]: adjustment.upper - pageSize,
      [Clutter.KEY_Page_Up]: this._scrollView.scroll - pageSize * 0.8,
      [Clutter.KEY_Page_Down]: this._scrollView.scroll + pageSize * 0.8
    };

    if (scroll[key] !== undefined) {
      return this._scrollView.scrollTo(scroll[key]);
    }

    // Tab and arrow key navigation
    const navTarget = this._getNavTarget(focused, key);

    if (navTarget) {
      this._scrollView.scrollToChild(navTarget);
      navTarget.grab_key_focus();

      return Clutter.EVENT_STOP;
    }

    return Clutter.EVENT_PROPAGATE;
  }

  _getNavTarget(focused, key) {
    const index = this._navIcons.indexOf(focused);
    const last = this._navIcons.length - 1;

    let targetIndex = index;

    if (index === -1) {
      if (key === Clutter.KEY_Tab) {
        targetIndex = 0;
      } else if (key === Clutter.KEY_ISO_Left_Tab) {
        targetIndex = last;
      }
    } else {
      if (key === Clutter.KEY_Tab) {
        targetIndex = index < last ? index + 1 : 0;
      } else if (key === Clutter.KEY_ISO_Left_Tab) {
        targetIndex = index > 0 ? index - 1 : last;
      } else if (key === Clutter.KEY_Left) {
        targetIndex = index - 1;
      } else if (key === Clutter.KEY_Right) {
        targetIndex = index + 1;
      } else if (key === Clutter.KEY_Up || key === Clutter.KEY_Down) {
        const sectionIndex = this._sections.findIndex(section =>
          section.icons.includes(focused));

        if (sectionIndex === -1) {
          return undefined;
        }

        const section = this._sections[sectionIndex];
        const localIndex = section.icons.indexOf(focused);
        const columns = this._settings.get_int('columns');
        const currentRow = Math.floor(localIndex / columns);
        const column = localIndex % columns;
        let targetSectionIndex = sectionIndex;
        let targetRow = currentRow;

        if (key === Clutter.KEY_Down) {
          if ((currentRow + 1) * columns < section.icons.length) {
            targetRow++;
          } else if (sectionIndex < this._sections.length - 1) {
            targetSectionIndex++;
            targetRow = 0;
          } else {
            return undefined;
          }
        } else if (currentRow > 0) {
          targetRow--;
        } else if (sectionIndex > 0) {
          targetSectionIndex--;
          targetRow = Math.floor(
            (this._sections[targetSectionIndex].icons.length - 1) / columns
          );
        } else {
          return undefined;
        }

        const targetIcons = this._sections[targetSectionIndex].icons;
        const targetRowStart = targetRow * columns;
        const targetRowLength = Math.min(columns, targetIcons.length - targetRowStart);

        return targetIcons[targetRowStart + Math.min(column, targetRowLength - 1)];
      }
    }

    return this._navIcons[targetIndex];
  }

  destroy() {
    this._stopDragMonitor();

    this._appSystem.disconnectObject(this);
    this._appFavorites.disconnectObject(this);
    this._parentalControls.disconnectObject(this);
    this._overview.disconnectObject(this);
    this._settings.disconnectObject(this);
    this._folderSettings.disconnectObject(this);

    for (const settings of this._folderSettingsById.values()) {
      settings.disconnectObject(this);
    }

    this._folderSettingsById.clear();

    if (this._redisplayLater) {
      this._laters.remove(this._redisplayLater);
    }

    if (this._dragEndLater) {
      this._laters.remove(this._dragEndLater);
    }

    this._destroySections();

    super.destroy();
  }
});

const VerticalScrollView = GObject.registerClass(
class VerticalScrollView extends St.ScrollView {
  _init(settings) {
    this._settings = settings;

    this._scroll = 0;
    this._trackpadTime = 0;

    this._scrollAnim = {
      lock: null,
      startTime: 0,
      startValue: 0,
      duration: 0,
      delta: 0
    };

    super._init({
      effect: new St.ScrollViewFade({
        fade_margins: new Clutter.Margin({
          top: 64,
          bottom: 64
        })
      }),
      hscrollbar_policy: St.PolicyType.NEVER,
      vscrollbar_policy: St.PolicyType.NEVER,
      x_expand: true,
      y_expand: true
    });

    this._scrollBox = new St.BoxLayout({
      x_align: Clutter.ActorAlign.CENTER,
      y_align: Clutter.ActorAlign.CENTER,
      x_expand: false,
      y_expand: false,
      orientation: Clutter.Orientation.VERTICAL
    });

    this.set_child(this._scrollBox);
  }

  add_child(child) {
    this._scrollBox.add_child(child);
  }

  scrollToChild(child) {
    const childBox = child.get_allocation_box();

    // Get the child's vertical position inside the scroll view
    let actor = child;
    let childY = childBox.y1;

    while ((actor = actor.get_parent()) !== this) {
      childY += actor.get_allocation_box().y1;
    }

    // Scroll to keep the child vertically centered
    const adjustment = this.vadjustment;

    const childCenter = childY + childBox.get_height() / 2;
    const scroll = childCenter - adjustment.page_size / 2;

    this.scrollTo(scroll);
  }

  scrollTo(scroll, animate = true, duration = 200) {
    const now = GLib.get_monotonic_time();

    const adjustment = this.vadjustment;
    const anim = this._scrollAnim;

    // Only scroll if the clamped distance is greater than zero to prevent
    // rapidly retriggering the animation while holding down a key
    const min = adjustment.lower;
    const max = adjustment.upper - adjustment.page_size;

    const scrollClamped = Math.clamp(scroll, min, max);
    const distance = Math.abs(this.scroll - scrollClamped);

    if (distance === 0) {
      return Clutter.EVENT_STOP;
    }

    this._scroll = scrollClamped;

    if (animate) {
      // Init scroll animation
      anim.startTime = now;
      anim.startValue = adjustment.value;
      anim.delta = this.scroll - adjustment.value;

      if (anim.lock === null) {
        anim.lock = global.stage.connect('after-paint', this._scrollAnimationFrame.bind(this));
        anim.duration = duration * 1000;
      }
    } else {
      // Cancel running animation
      if (anim.lock) {
        anim.lock = global.stage.disconnect(anim.lock) || null;
      }

      adjustment.value = this.scroll;
    }

    // Redraw to trigger the next animation frame
    this.queue_redraw();

    return Clutter.EVENT_STOP;
  }

  _scrollAnimationFrame() {
    const now = GLib.get_monotonic_time();

    const adjustment = this.vadjustment;
    const anim = this._scrollAnim;

    // Animate towards the scroll target
    const elapsed = now - anim.startTime;
    const progress = Math.clamp(elapsed / anim.duration, 0, 1);

    adjustment.value = anim.startValue + anim.delta * easeOutCubic(progress);

    if (progress >= 1) {
      anim.lock = global.stage.disconnect(anim.lock) || null;
    }

    this.queue_redraw();
  }

  vfunc_scroll_event(event) {
    if (this._settings.get_boolean('animate-scroll')) {
      return this._animateScroll(event);
    }

    return super.vfunc_scroll_event(event);
  }

  _animateScroll(event) {
    const now = GLib.get_monotonic_time();

    // Ignore emulated events
    if (event.get_flags() & Clutter.EventFlags.FLAG_POINTER_EMULATED) {
      return Clutter.EVENT_STOP;
    }

    // Get scroll delta
    const adjustment = this.vadjustment;

    const direction = event.get_scroll_direction();
    const step = adjustment.page_size ** (2 / 3);

    let delta = 0;
    let animate = false;

    if (direction === Clutter.ScrollDirection.SMOOTH) {
      // Sometimes events without a smooth delta are emitted when using a
      // trackpad, so this debounce timestamp is used to prevent any sudden
      // jumps while scrolling
      this._trackpadTime = now;

      delta = event.get_scroll_delta()[Clutter.Orientation.VERTICAL] ?? 0;
    } else if (now - this._trackpadTime > 1000 * 1000) {
      if (direction === Clutter.ScrollDirection.UP) {
        delta = -1;
      } else if (direction === Clutter.ScrollDirection.DOWN) {
        delta = 1;
      }

      animate = true;
    }

    // Animate to the new scroll position
    const min = adjustment.lower;
    const max = adjustment.upper - adjustment.page_size;

    const clampedScroll = Math.clamp(this.scroll + delta * step, min, max);
    const distance = Math.abs(this.scroll - clampedScroll);
    const duration = (distance / 100) * 200;

    if (distance === 0) {
      return Clutter.EVENT_STOP;
    }

    return this.scrollTo(clampedScroll, animate, duration);
  }

  destroy() {
    if (this._scrollAnim.lock) {
      global.stage.disconnect(this._scrollAnim.lock);
    }
  }

  get scroll() {
    return this._scroll;
  }
});

const VerticalLayout = GObject.registerClass(
class VerticalLayout extends Clutter.LayoutManager {
  _init(settings) {
    super._init();

    this._settings = settings;

    settings.connectObject('changed', (_, key) => {
      if (['columns', 'icon-spacing'].includes(key)) {
        this._columns = settings.get_int('columns');
        this._spacing = settings.get_int('icon-spacing');

        this.layout_changed();
      }
    }, this);

    this._columns = settings.get_int('columns');
    this._spacing = settings.get_int('icon-spacing');
  }

  vfunc_get_preferred_width(container, _forHeight) {
    const children = container.get_children();
    const childSize = this._getMinChildSize(children);

    const columns = Math.min(children.length, this._columns);
    const size = columns * childSize + (columns - 1) * this._spacing;

    if (columns) {
      return [size, size];
    }

    return [0, 0];
  }

  vfunc_get_preferred_height(container, _forWidth) {
    const children = container.get_children();
    const childSize = this._getMinChildSize(children);

    const rows = Math.ceil(children.length / this._columns);
    const size = rows * childSize + (rows - 1) * this._spacing;

    if (rows) {
      return [size, size];
    }

    return [0, 0];
  }

  vfunc_allocate(container, _box) {
    const children = container.get_children();
    const childSize = this._getMinChildSize(children);

    const childBox = new Clutter.ActorBox();

    for (let i = 0; i < children.length; i++) {
      const col = i % this._columns;
      const row = Math.floor(i / this._columns);

      const x = col * (childSize + this._spacing);
      const y = row * (childSize + this._spacing);

      const [_minWidth, _minHeight,
        naturalWidth, naturalHeight] = children[i].get_preferred_size();

      childBox.set_origin(
        Math.floor(x),
        Math.floor(y)
      );

      childBox.set_size(
        Math.max(childSize, naturalWidth),
        Math.max(childSize, naturalHeight)
      );

      children[i].allocate(childBox);
    }
  }

  _getMinChildSize(children) {
    let minWidth = 0;
    let minHeight = 0;

    children.forEach(child => {
      const childMinHeight = child.get_preferred_height(-1)[0];
      const childMinWidth = child.get_preferred_width(-1)[0];

      minWidth = Math.max(minWidth, childMinWidth);
      minHeight = Math.max(minHeight, childMinHeight);
    });

    return Math.max(minWidth, minHeight);
  }

  destroy() {
    this._settings.disconnectObject(this);
  }
});
