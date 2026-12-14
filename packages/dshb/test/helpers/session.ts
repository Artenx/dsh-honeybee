import { checkSessionLog } from '@deepseek-ai/dsh-session'
import type { SessionHeader } from '@deepseek-ai/dsh-session'
import { Session } from '@deepseek-ai/dsh-session-store'
import { ArraySessionData } from '@deepseek-ai/dsh-session-data'
import type { SessionDataService } from '@deepseek-ai/dsh-session-data'

/**
 * 0.3.0 把会话实现拆到 @deepseek-ai/dsh-session-store：Session 类只接受
 * SessionData（fromData）。单测里用 ArraySessionData + 无状态 service 桩构造
 * 一个等价的 detached 会话，事件语义仍由上游 Session 校验。
 */
const sessionDataService = {
  getState: () => undefined,
  getStates: () => ({ asOfSeq: -1, states: {}, meta: {} }),
} as unknown as SessionDataService

export function createSession(header: SessionHeader): Session {
  const log = checkSessionLog(header.id, header, [], 0, 'detached')
  return Session.fromData(new ArraySessionData(log, sessionDataService), { mode: 'create' })
}
