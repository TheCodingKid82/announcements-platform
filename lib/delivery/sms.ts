import type { DeliveryJob, DeliveryResult } from "./types";

export async function sendSms(job: DeliveryJob): Promise<DeliveryResult> {
  const { TWILIO_ACCOUNT_SID: sid, TWILIO_AUTH_TOKEN: token, TWILIO_FROM_NUMBER: from } = process.env;
  if (!sid || !token || !from) {
    if (process.env.PLATFORM_WORKER === "true") return { status: "failed", failureReason: "SMS unavailable" };
    return { status: "delivered", externalId: `local_sms_${job.id}` };
  }

  // Twilio's REST API works on both Node and workerd without the Node SDK.
  const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
    method: "POST",
    headers: { Authorization: "Basic " + btoa(`${sid}:${token}`) },
    body: new URLSearchParams({ To: job.to, From: from, Body: job.text }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) return { status: "failed", failureReason: `SMS provider returned ${response.status}` };
  const message = await response.json() as { sid?: string };
  if (!message.sid) return { status: "failed", failureReason: "Invalid SMS response" };
  return { status: "delivered", externalId: message.sid };
}
