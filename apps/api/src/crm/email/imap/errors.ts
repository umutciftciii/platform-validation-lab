/**
 * EMAIL-SETUP E2 (DP-373, ADR-032 D21): IMAP (imapflow), SMTP (nodemailer) and socket / TLS
 * errors → the platform's reason codes. Only codes leave this module: never a server's greeting,
 * response text, user name or password (those can be in an error's message), so nothing a mail
 * server says reaches a log, an audit event or the console.
 */
import { MailProviderError, type MailErrorCode } from "../providers/types.js";

/** Node / OpenSSL codes of a certificate the client refuses (expired, untrusted, wrong name). */
const CERT_CODES = new Set([
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "CERT_REVOKED",
  "CERT_UNTRUSTED",
  "CERT_REJECTED",
  "CERT_SIGNATURE_FAILURE",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_DECRYPT_CERT_SIGNATURE",
  "INVALID_CA",
  "PATH_LENGTH_EXCEEDED",
  "INVALID_PURPOSE",
  "HOSTNAME_MISMATCH",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "ERR_TLS_CERT_ALTNAME_FORMAT",
]);

const TIMEOUT_CODES = new Set([
  "ETIMEDOUT",
  "ESOCKETTIMEDOUT",
  "CONNECT_TIMEOUT",
  "GREETING_TIMEOUT",
  "UPGRADE_TIMEOUT",
  "ABORT_ERR",
]);
const NETWORK_CODES = new Set([
  "ECONNRESET",
  "EPIPE",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENETDOWN",
  "EHOSTDOWN",
  "EAI_AGAIN",
  "NoConnection",
  "EConnectionClosed",
  "ESOCKET",
  "ECONNECTION",
]);

interface ErrorLike {
  name?: string;
  code?: unknown;
  errno?: unknown;
  responseCode?: unknown;
  command?: unknown;
  authenticationFailed?: unknown;
  tlsFailed?: unknown;
  serverResponseCode?: unknown;
  cause?: unknown;
  reason?: unknown;
}

/** The first certificate / socket code found on the error or its causes. */
function codesOf(error: unknown): string[] {
  const out: string[] = [];
  let e: unknown = error;
  for (let depth = 0; e && typeof e === "object" && depth < 5; depth++) {
    const x = e as ErrorLike;
    if (typeof x.code === "string") out.push(x.code);
    if (typeof x.reason === "string" && /^[A-Z_]{4,}$/.test(x.reason)) out.push(x.reason);
    // nodemailer keeps the socket's code only in the message ("connect ECONNREFUSED …").
    const sys = /\b(ECONNREFUSED|ENOTFOUND|ETIMEDOUT|ECONNRESET|EHOSTUNREACH|ENETUNREACH)\b/.exec(
      String((x as { message?: unknown }).message ?? ""),
    );
    if (sys?.[1]) out.push(sys[1]);
    e = x.cause;
  }
  return out;
}

export const isCertificateError = (error: unknown): boolean =>
  codesOf(error).some((c) => CERT_CODES.has(c)) ||
  /certificate|self[- ]signed|altnames/i.test(String((error as Error)?.message ?? ""));

/** An IMAP failure (connection, login, command) as a reason code. */
export function imapErrorCode(error: unknown): MailErrorCode {
  if (error instanceof MailProviderError) return error.code;
  const e = (error ?? {}) as ErrorLike;
  if (e.authenticationFailed === true) return "auth_failed";
  if (
    typeof e.serverResponseCode === "string" &&
    /^(AUTHENTICATIONFAILED|AUTHORIZATIONFAILED)$/i.test(e.serverResponseCode)
  ) {
    return "auth_failed";
  }
  if (isCertificateError(error)) return "certificate_invalid";
  if (e.tlsFailed === true) return "tls_required";
  const codes = codesOf(error);
  if (codes.includes("ECONNREFUSED")) return "connection_refused";
  if (codes.includes("ENOTFOUND")) return "host_not_found";
  if (codes.some((c) => TIMEOUT_CODES.has(c))) return "timeout";
  if (codes.some((c) => NETWORK_CODES.has(c))) return "network_error";
  if (/timeout/i.test(String((error as Error)?.message ?? ""))) return "timeout";
  if (/STARTTLS/i.test(String((error as Error)?.message ?? ""))) return "tls_required";
  return "bad_response";
}

/**
 * An SMTP failure as a reason code. `phase`: a connection check (`test`), or a send whose message
 * was not yet handed over (`before_data`: nothing was sent, safe to send again) or was handed over
 * completely (`after_data`: a broken connection now means it may have left — `outcome_unknown`;
 * the send is never repeated automatically). nodemailer names "CONN" as the command of any closed
 * connection, so the caller tells the phase (it sees the message stream end), not the error.
 */
export function smtpErrorCode(
  error: unknown,
  phase: "test" | "before_data" | "after_data",
): MailErrorCode {
  if (error instanceof MailProviderError) return error.code;
  const e = (error ?? {}) as ErrorLike;
  const command = typeof e.command === "string" ? e.command : "";
  const status = typeof e.responseCode === "number" ? e.responseCode : null;
  const code = typeof e.code === "string" ? e.code : "";
  if (code === "EAUTH") {
    // 454 / 4xx: a temporary authentication failure (the server's problem), else refused.
    return status !== null && status >= 400 && status < 500 ? "send_deferred" : "auth_failed";
  }
  if (isCertificateError(error)) return "certificate_invalid";
  if (code === "ETLS" || /STARTTLS/i.test(command)) return "tls_required";
  const codes = codesOf(error);
  if (codes.includes("ECONNREFUSED")) return "connection_refused";
  if (codes.includes("ENOTFOUND") || code === "EDNS") return "host_not_found";
  // An answer of the server: the e-mail was not accepted (whatever the phase).
  if (status !== null && status >= 500) {
    if (/^MAIL/i.test(command)) return "sender_refused";
    return "message_rejected";
  }
  if (status !== null && status >= 400) return "send_deferred";
  if (code === "EENVELOPE") return /^MAIL/i.test(command) ? "sender_refused" : "message_rejected";
  if (code === "EMESSAGE") return "message_rejected";
  if (phase === "after_data") return "outcome_unknown";
  const timedOut = codes.some((c) => TIMEOUT_CODES.has(c));
  if (phase === "test") return timedOut ? "timeout" : "network_error";
  return "connection_failed";
}
