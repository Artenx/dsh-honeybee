import { afterEach, describe, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { homeFromMirrorPath, projectKey, resolveDshHome, sessionDirectory, sessionFile } from '../../src/core/sync/session-paths.js'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('sync session paths', () => {
  it('derives DSH_HOME from POSIX and Windows mirror paths', () => {
    expect(homeFromMirrorPath('/srv/dsh/.dsh/dshb/mirrors/node-a/work')).toBe('/srv/dsh/.dsh')
    expect(homeFromMirrorPath('D:\\Data\\.dsh\\dshb\\mirrors\\node-a\\work')).toBe('D:\\Data\\.dsh')
    expect(homeFromMirrorPath('/tmp/work')).toBeUndefined()
  })

  it('matches DSH project key normalization', () => {
    expect(projectKey('/home/mt/.dsh')).toBe('--home-mt-.dsh--')
    expect(projectKey('C:\\Work\\App')).toBe('--C-Work-App--')
    expect(projectKey('/tmp/a~b')).toBe('--tmp-a~007Eb--')
  })

  it('uses DSH_HOME and the shared project key for session files', () => {
    vi.stubEnv('DSH_HOME', '/custom/dsh-home')
    const localPath = '/custom/dsh-home/dshb/mirrors/node-a/work'
    expect(resolveDshHome(localPath)).toBe('/custom/dsh-home')
    expect(sessionDirectory(localPath, 'session-1')).toBe(join('/custom/dsh-home', 'sessions', '--custom-dsh-home-dshb-mirrors-node-a-work--', 'session-1'))
    expect(sessionFile(localPath, 'session-1')).toBe(join('/custom/dsh-home', 'sessions', '--custom-dsh-home-dshb-mirrors-node-a-work--', 'session-1', 'session.v4.jsonl.zstd'))
  })
})
