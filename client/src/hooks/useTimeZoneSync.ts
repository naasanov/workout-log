import { useEffect } from 'react';
import clientApi from '../api/clientApi';
import { useUser } from '../context/UserProvider';

// Once per sign-in, stores the browser's IANA zone on the account when it
// differs from the stored one. Failures are ignored; the next load retries.
export default function useTimeZoneSync(): void {
  const { user } = useUser();
  const signedIn = !!user;

  useEffect(() => {
    if (!signedIn) return;
    let cancelled = false;
    (async () => {
      try {
        const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        if (!zone) return;
        const res = await clientApi.get('/users');
        if (cancelled || res.data?.data?.timeZone === zone) return;
        await clientApi.put('/users/time-zone', { timeZone: zone });
      } catch {
        // Best-effort sync.
      }
    })();
    return () => { cancelled = true; };
  }, [signedIn]);
}
