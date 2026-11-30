// Email to a business OWNER (not to their customers) through Resend.
// Lifted from smb-lifecycle-email's sendEmail (plan smooth-pondering-quill, Round A, 2026-11-30) so the
// weekly digest can reach the owner without going through message-sender, which only sends to members.
// smb-lifecycle-email keeps its own copy for now (not redeployed in this round).
//
// Pure: the API key and fetch are passed in, so vitest can load it.

export const OWNER_FROM_EMAIL = 'Royal <royal@royaltyapp.ai>'

export interface OwnerEmail {
  to: string
  subject: string
  html: string
}

export interface OwnerEmailResult {
  success: boolean
  messageId?: string
  error?: string
}

export async function sendOwnerEmail(
  apiKey: string | undefined | null,
  email: OwnerEmail,
  fetchImpl: typeof fetch = fetch
): Promise<OwnerEmailResult> {
  // No key means no email: never report a send that didn't happen.
  if (!apiKey) return { success: false, error: 'RESEND_API_KEY not set' }
  if (!email.to || !email.to.includes('@')) return { success: false, error: 'No owner email address' }

  try {
    const response = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ from: OWNER_FROM_EMAIL, to: email.to, subject: email.subject, html: email.html }),
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) {
      return { success: false, error: `Resend ${response.status}: ${data?.message || JSON.stringify(data)}` }
    }
    return { success: true, messageId: data?.id }
  } catch (err) {
    return { success: false, error: (err as Error).message }
  }
}
