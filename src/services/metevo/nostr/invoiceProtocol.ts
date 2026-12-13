import { HEX64_PATTERN } from './types';
import type { InvoiceMessage } from './types';

export interface RumorBody {
  content: string;
  tags: string[][];
}

const PROTOCOL_VERSION = '1';
const BOLT11_PREFIX = 'ln';
const ANSWER_STATUSES = ['delivered', 'declined'] as const;
const RECEIPT_STATUSES = ['paid', 'declined', 'expired'] as const;

function optionalTag(name: string, value: string | null): string[][] {
  return value === null ? [] : [[name, value]];
}

function buildContent(message: InvoiceMessage): string {
  switch (message.type) {
    case 'request':
      return `METEVO invoice request: ${message.amountUsd} USD`;
    case 'answer':
      return message.status === 'delivered' && message.invoice !== null
        ? `METEVO invoice: ${message.invoice}`
        : 'METEVO invoice request declined';
    case 'receipt':
      return `METEVO payment ${message.status}`;
  }
}

export function encodeInvoiceMessage(message: InvoiceMessage): RumorBody {
  const marker = ['metevo', PROTOCOL_VERSION];
  switch (message.type) {
    case 'request':
      return {
        content: buildContent(message),
        tags: [
          marker,
          ['payment', 'request', message.requestId],
          ['amount', String(message.amountUsd)],
          ...optionalTag('asset', message.assetId),
          ...optionalTag('node', message.senderNodePubkey),
          ['expiration', String(Math.floor(message.expiresAt / 1000))],
        ],
      };
    case 'answer':
      return {
        content: buildContent(message),
        tags: [
          marker,
          ['payment', 'request', message.requestId],
          ['status', message.status],
          ...optionalTag('bolt11', message.invoice),
          ...optionalTag('payment_hash', message.paymentHash),
        ],
      };
    case 'receipt':
      return {
        content: buildContent(message),
        tags: [
          marker,
          ['payment', 'receipt', message.requestId],
          ['status', message.status],
          ...optionalTag('payment_hash', message.paymentHash),
          ...optionalTag('preimage', message.preimage),
        ],
      };
  }
}

function tagValue(tags: string[][], name: string): string | null {
  const tag = tags.find((candidate) => candidate[0] === name);
  return tag !== undefined && typeof tag[1] === 'string' ? tag[1] : null;
}

function optionalHex(value: string | null): string | null | undefined {
  if (value === null) return null;
  return HEX64_PATTERN.test(value) ? value : undefined;
}

function parseAnswer(tags: string[][], requestId: string): InvoiceMessage | null {
  const status = tagValue(tags, 'status');
  if (!ANSWER_STATUSES.some((allowed) => allowed === status)) return null;
  const invoice = tagValue(tags, 'bolt11');
  const paymentHash = optionalHex(tagValue(tags, 'payment_hash'));
  if (paymentHash === undefined) return null;
  if (status === 'delivered' && (invoice === null || !invoice.startsWith(BOLT11_PREFIX))) {
    return null;
  }
  return {
    type: 'answer',
    requestId,
    status: status as 'delivered' | 'declined',
    invoice,
    paymentHash,
  };
}

function parseReceipt(tags: string[][], requestId: string): InvoiceMessage | null {
  const status = tagValue(tags, 'status');
  if (!RECEIPT_STATUSES.some((allowed) => allowed === status)) return null;
  const paymentHash = optionalHex(tagValue(tags, 'payment_hash'));
  const preimage = optionalHex(tagValue(tags, 'preimage'));
  if (paymentHash === undefined || preimage === undefined) return null;
  return {
    type: 'receipt',
    requestId,
    status: status as 'paid' | 'declined' | 'expired',
    paymentHash,
    preimage,
  };
}

function parseRequest(tags: string[][], requestId: string): InvoiceMessage | null {
  const amountText = tagValue(tags, 'amount');
  const expirationText = tagValue(tags, 'expiration');
  if (amountText === null || expirationText === null) return null;
  const amountUsd = Number(amountText);
  const expirationSeconds = Number(expirationText);
  if (!Number.isFinite(amountUsd) || amountUsd <= 0) return null;
  if (!Number.isFinite(expirationSeconds) || expirationSeconds <= 0) return null;
  const senderNodePubkey = tagValue(tags, 'node');
  return {
    type: 'request',
    requestId,
    amountUsd,
    assetId: tagValue(tags, 'asset'),
    senderNodePubkey,
    expiresAt: Math.round(expirationSeconds * 1000),
  };
}

export function parseInvoiceMessage(tags: unknown): InvoiceMessage | null {
  if (!Array.isArray(tags)) return null;
  if (!tags.every((tag) => Array.isArray(tag) && tag.every((item) => typeof item === 'string'))) {
    return null;
  }
  const stringTags = tags as string[][];
  if (tagValue(stringTags, 'metevo') !== PROTOCOL_VERSION) return null;
  const paymentTag = stringTags.find((tag) => tag[0] === 'payment');
  if (paymentTag === undefined) return null;
  const [, kind, requestId] = paymentTag;
  if (typeof requestId !== 'string' || !HEX64_PATTERN.test(requestId)) return null;
  if (kind === 'request') {
    // The same payment tag opens both a request and its answer; the status tag tells them apart.
    return tagValue(stringTags, 'status') === null
      ? parseRequest(stringTags, requestId)
      : parseAnswer(stringTags, requestId);
  }
  if (kind === 'receipt') return parseReceipt(stringTags, requestId);
  return null;
}

export function isExpired(message: InvoiceMessage, nowMs: number): boolean {
  return message.type === 'request' && nowMs >= message.expiresAt;
}
