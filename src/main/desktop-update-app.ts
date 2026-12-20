import { app, dialog, MenuItem, shell, type BrowserWindow, type Menu } from 'electron'
import type { UpdateView } from '../shared/desktop-updates'
import { runningBrewCopy } from './desktop-update-brew'
import {
  admitBrewEditor,
  DetachedBrewOwner,
  supervisorRoot,
  verifySupervisor,
  type SupervisorPins,
} from './desktop-update-brew-channel'
import { BrewInstaller } from './desktop-update-brew-installer'
import { brewApp, brewAppDirectory } from './desktop-update-brew-proof'
import type { DesktopUpdateConfig } from './desktop-update-source'
import { DesktopUpdates, type DesktopUpdateOptions } from './desktop-updates'

declare const __IRODORI_DESKTOP_UPDATE_CONFIG__: DesktopUpdateConfig | null
declare const __IRODORI_HOMEBREW_PUBLIC_KEY__: string | null
declare const __IRODORI_PRIVATE_BREW_SUPERVISOR__: SupervisorPins | null

function appEnrollment(key: string) {
  try {
    return runningBrewCopy(app, key)
  } catch {
    return null // Unknown account, runtime or path: don't interfere with ordinary startup.
  }
}

// Only an explicit native menu command can start registration. No renderer
// channel, startup scan, automatic check or launch argument can request it.
export function addBrewEnrollment(menu: Menu, available: () => BrowserWindow | null) {
  if (!__IRODORI_HOMEBREW_PUBLIC_KEY__) return
  const enrollment = appEnrollment(__IRODORI_HOMEBREW_PUBLIC_KEY__)
  const submenu = menu.items[0]?.submenu
  if (!enrollment || !submenu) return
  const item = new MenuItem({
    id: 'homebrew-enrollment',
    label: 'Homebrew registration…',
    async click() {
      const window = available()
      if (!item.enabled || !window) return
      item.enabled = false
      const frame = window.webContents.mainFrame
      const current = () => window === available() && window.webContents.mainFrame === frame
      try {
        await enrollment.review(async (registered) => {
          const { response } = await dialog.showMessageBox(window, {
            type: 'question',
            message: registered
              ? 'Forget this Homebrew registration?'
              : 'Register this Homebrew copy of Irodori?',
            detail: `Irodori ${app.getVersion()} · ~/Applications/${brewAppDirectory}/${brewApp}\n\n${
              registered
                ? 'This removes only the local registration. Homebrew still owns the app.'
                : 'Remember this installation on this Mac. This does not authorize downloads, updates or restarts.'
            }`,
            buttons: [registered ? 'Forget registration' : 'Register this copy', 'Cancel'],
            defaultId: 1,
            cancelId: 1,
            noLink: true,
          })
          return response === 0
        }, current)
      } catch {
        if (current())
          await dialog.showMessageBox(window, {
            type: 'warning',
            message: 'Could not confirm this Homebrew installation.',
            detail: 'Check the app and its Homebrew receipt. No update was started.',
          })
      } finally {
        item.enabled = true
      }
    },
  })
  submenu.insert(1, item)
}

// Run before opening any settings or catalog. On a private build, missing
// evidence must never fall through to an unguarded normal launch.
export async function admitManagedUpdate() {
  if (!__IRODORI_PRIVATE_BREW_SUPERVISOR__) return
  const enrollment =
    __IRODORI_HOMEBREW_PUBLIC_KEY__ && appEnrollment(__IRODORI_HOMEBREW_PUBLIC_KEY__)
  if (!enrollment) throw Error('The private managed editor cannot open this profile.')
  const root = supervisorRoot(app.getPath('userData'))
  const pins = __IRODORI_PRIVATE_BREW_SUPERVISOR__
  const verify = () => verifySupervisor(root, pins)
  await verify()
  const healthy = await admitBrewEditor(root, app.getVersion())
  return new BrewInstaller(enrollment, new DetachedBrewOwner(root, verify), fetch, healthy)
}

export function appUpdates(changed: (view: UpdateView) => void, installer?: BrewInstaller) {
  const test = globalThis as {
    __irodoriTestUiMode?: string
    __irodoriTestUpdates?: Pick<
      DesktopUpdateOptions,
      'config' | 'runtime' | 'request' | 'openExternal' | 'installer'
    >
  }
  // Only the isolated, unpackaged test entry can inject a transport. A normal
  // dev launch is inert; even packaged test profiles must not contact a real feed.
  const isolated = app.commandLine.hasSwitch('user-data-dir')
  const fixture =
    isolated && !app.isPackaged && test.__irodoriTestUiMode ? test.__irodoriTestUpdates : null
  return new DesktopUpdates({
    version: app.getVersion(),
    appPath: app.isPackaged || fixture ? app.getAppPath() : null,
    profile: app.getPath('userData'),
    config: app.isPackaged && !isolated ? __IRODORI_DESKTOP_UPDATE_CONFIG__ : null,
    openExternal: (url) => shell.openExternal(url),
    installer,
    ...fixture,
    changed,
  })
}
