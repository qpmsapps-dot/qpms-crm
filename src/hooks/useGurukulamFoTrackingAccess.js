import { useEffect, useState } from 'react';
import { authenticatedApiRequest } from '../services/api.js';
import {
  canCheckGurukulamFoTracking, gurukulamFoTrackingApi, gurukulamFoTrackingEnabled,
} from '../utils/gurukulamFoTracking.js';

export function useGurukulamFoTrackingAccess(user) {
  const id = gurukulamFoTrackingEnabled && canCheckGurukulamFoTracking(user) ? user.id : null;
  const [verified, setVerified] = useState(null);
  useEffect(() => {
    if (!id) return undefined;
    const controller = new AbortController();
    authenticatedApiRequest({ url: gurukulamFoTrackingApi + '/access', signal: controller.signal })
      .then(({ data }) => {
        if (!controller.signal.aborted) setVerified({ id, allowed: data?.allowed === true });
      })
      .catch(() => {
        if (!controller.signal.aborted) setVerified({ id, allowed: false });
      });
    return () => controller.abort();
  }, [id]);
  return {
    allowed: Boolean(id && verified?.id === id && verified.allowed),
    pending: Boolean(id && verified?.id !== id),
  };
}
