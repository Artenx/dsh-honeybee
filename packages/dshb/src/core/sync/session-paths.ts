import { homedir } from 'node:os'
import { join } from 'node:path'

export function homeFromMirrorPath(localPath: string): string | undefined {
  const normalized = localPath.replaceAll('\\', '/')
  const index = normalized.lastIndexOf('/dshb/mirrors/')
  if (index <= 0) return undefined
  return localPath.slice(0, index)
}

export function resolveDshHome(localPath?: string): string {
  return (localPath === undefined ? undefined : homeFromMirrorPath(localPath))
    ?? process.env.DSH_HOME
    ?? join(homedir(), '.dsh')
}

/** 与 dsh-session-persistence-jsonl 的 projectKey 逐字符一致。 */
export function projectKey(cwd: string): string {
  let readable = ''
  let separatorRun = false
  for (const ch of cwd) {
    if (ch === '/' || ch === '\\' || ch === ':') {
      if (!separatorRun) readable += '-'
      separatorRun = true
    } else if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) {
      readable += ch
      separatorRun = false
    } else {
      readable += `~${ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`
      separatorRun = false
    }
  }
  return `--${(readable.replace(/^-+/, '') || 'root').slice(0, 251)}--`
}

export function sessionDirectory(localPath: string, sessionId: string): string {
  return join(resolveDshHome(localPath), 'sessions', projectKey(localPath), sessionId)
}

export function sessionFile(localPath: string, sessionId: string): string {
  return join(sessionDirectory(localPath, sessionId), 'session.v4.jsonl.zstd')
}
