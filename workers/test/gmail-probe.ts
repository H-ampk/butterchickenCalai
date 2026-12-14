import { pollGmail, type Intake, type ReceivedMail } from '../src/gmail/poll.ts'

export const fakeEnv = {
  GMAIL_CLIENT_ID: 'fake-client',
  GMAIL_CLIENT_SECRET: 'fake-secret',
  GMAIL_REFRESH_TOKEN: 'fake-refresh',
}

export class MemoryIntake implements Intake {
  readonly jobs = new Map<string, ReceivedMail>()
  async has({ mailboxId, messageId }: ReceivedMail) {
    return this.jobs.has(JSON.stringify([mailboxId, messageId]))
  }
  async enqueueOnce(mail: ReceivedMail) {
    const key = JSON.stringify([mail.mailboxId, mail.messageId])
    if (this.jobs.has(key)) return 'duplicate' as const
    this.jobs.set(key, mail)
    return 'received' as const
  }
}

export const token = { access_token: 'fake-access', expires_in: 3600 }
export const subject = { name: 'Subject', value: 'SDGS' }

export default {
  async scheduled() {
    const intake = new MemoryIntake()
    const request: typeof fetch = async (_, init) => {
      if (init?.method === 'POST') return Response.json(token)
      return Response.json(String(_).includes('format=full')
        ? { id: 'one', payload: { headers: [subject], mimeType: 'text/plain', body: { data: 'YWJj' } } }
        : { messages: [{ id: 'one' }] })
    }
    const options = { mailboxId: 'fixture', env: fakeEnv, intake, request }
    const first = await pollGmail(options)
    const second = await pollGmail(options)
    if (first.received !== 1 || second.received || first.errors.length || second.errors.length ||
        intake.jobs.size !== 1) throw new Error('probe_failed')
  },
} satisfies ExportedHandler
