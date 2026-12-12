import { useEffect, useState } from 'react';

import { ContactNfcStatus, getContactNfcStatus } from '../services/metevo/contactNfc';

/** In-person payments need the same NFC hardware as contact sharing. */
export function useNfcStatus(): ContactNfcStatus | null {
  const [status, setStatus] = useState<ContactNfcStatus | null>(null);
  useEffect(() => {
    let alive = true;
    void getContactNfcStatus().then((next) => {
      if (alive) setStatus(next);
    });
    return () => {
      alive = false;
    };
  }, []);
  return status;
}

/** Why an in-person payment cannot start, or null when NFC is ready. */
export function nfcUnavailableNote(status: ContactNfcStatus): string | null {
  if (status === 'unsupported') return 'This phone has no NFC, so in-person payments are not available.';
  if (status === 'disabled') return 'NFC is off. Turn it on in the phone settings, then try again.';
  return null;
}
