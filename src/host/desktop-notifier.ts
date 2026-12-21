import { execFile } from 'node:child_process'
import { join, sep } from 'node:path'
import { promisify } from 'node:util'

export interface DesktopMessage {
  title: string
  body: string
  taskId: string
  port?: number
}

export type DesktopNotifier = (message: DesktopMessage) => Promise<void>

const run = promisify(execFile)

// Only this constant is evaluated. Display text uses text nodes, never shell or XML interpolation.
const windowsToast = String.raw`
$ErrorActionPreference = 'Stop'
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.UI.Notifications.ToastNotification, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.UI.Notifications.ToastNotifier, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.UI.Notifications.NotificationSetting, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
$doc = [Windows.Data.Xml.Dom.XmlDocument]::new()
$doc.LoadXml('<toast><visual><binding template="ToastGeneric"><text/><text/></binding></visual></toast>')
$text = $doc.GetElementsByTagName('text')
[void]$text.Item(0).AppendChild($doc.CreateTextNode($env:AGY_TOAST_TITLE))
[void]$text.Item(1).AppendChild($doc.CreateTextNode($env:AGY_TOAST_BODY))
if ($env:AGY_TOAST_URL) {
  $doc.DocumentElement.SetAttribute('activationType', 'protocol')
  $doc.DocumentElement.SetAttribute('launch', $env:AGY_TOAST_URL)
}
$appId = Get-StartApps | Where-Object { $_.AppID -like '*\WindowsPowerShell\v1.0\powershell.exe' -or $_.AppID -eq 'Microsoft.WindowsPowerShell' } | Select-Object -First 1 -ExpandProperty AppID
if (!$appId) { $appId = 'Microsoft.WindowsPowerShell' }
$notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId)
if ($null -ne $notifier.Setting -and $notifier.Setting -ne [Windows.UI.Notifications.NotificationSetting]::Enabled) { throw 'Notifications unavailable' }
$notifier.Show([Windows.UI.Notifications.ToastNotification]::new($doc))
`

const appleScript = [
  'on run argv',
  'display notification (item 2 of argv) with title (item 1 of argv)',
  'end run',
].join('\n')

function singleLine(text: string): string {
  return Array.from(text.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').trim()).slice(0, 128).join('')
}

export function desktopCommand(message: DesktopMessage, platform = process.platform): {
  file: string; args: string[]; env?: NodeJS.ProcessEnv
} {
  const title = singleLine(message.title)
  const body = singleLine(message.body)
  if (platform === 'win32') {
    const port = message.port
    const url = port && Number.isInteger(port) && port > 0 && port < 65536
      ? 'http://127.0.0.1:' + port + '/?taskId=' + encodeURIComponent(message.taskId)
      : ''
    const windows = process.env.SystemRoot || process.env.windir
    return {
      file: windows ? join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : 'powershell.exe',
      args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', windowsToast],
      env: { AGY_TOAST_TITLE: title, AGY_TOAST_BODY: body, AGY_TOAST_URL: url },
    }
  }
  if (platform === 'darwin') {
    return { file: join(sep, 'usr', 'bin', 'osascript'), args: ['-e', appleScript, title, body] }
  }
  if (platform === 'linux') {
    // Some daemons interpret body markup. Treat every task title as plain text.
    const escaped = body.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    return { file: 'notify-send', args: ['--app-name=Agy Board', '--expire-time=10000', '--', title, escaped] }
  }
  throw new Error('Desktop notifications are unavailable on this platform.')
}

export const notifyDesktop: DesktopNotifier = async (message) => {
  const { file, args, env } = desktopCommand(message)
  await run(file, args, {
    shell: false, windowsHide: true, timeout: 8000, maxBuffer: 32_768,
    env: env ? { ...process.env, ...env } : process.env,
  })
}
