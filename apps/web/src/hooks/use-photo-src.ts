import { useEffect, useState } from 'react';
import { getPhotoUrl } from '@/lib/url-utils';

/**
 * The address an `<img>` shows a profile photo from (S9, security audit, DECISIONS #75, 2026-12-14).
 *
 * `/uploads/photos/` needs a sign-in since 2026-12-14; an `<img src>` cannot send the token, so the
 * photo is fetched WITH the token and shown from a `blob:` address this page makes (the served app's
 * CSP allows `img-src blob:` for this). The address is released when the photo changes or the
 * component goes away.
 *
 * - `''` while loading and when the photo cannot be loaded (no session, a deleted file, a forced
 *   password change): the caller shows the initials instead, as it does with no photo at all. No
 *   message: a missing avatar is not an error the user can act on.
 * - The token is sent only for the server's own `/uploads/photos/...` paths (the only kind a save
 *   accepts, auth.service). An older absolute address is used as it is, without the token.
 * - Deliberately NOT through api-client: its 401 handling signs the user out, which a photo must never do.
 */
export function usePhotoSrc(photoUrl: string | undefined | null): string {
  const [src, setSrc] = useState('');

  useEffect(() => {
    if (!photoUrl) { setSrc(''); return; }
    if (!photoUrl.startsWith('/uploads/photos/')) { setSrc(getPhotoUrl(photoUrl)); return; }

    setSrc('');
    let cancelled = false;
    let objectUrl = '';
    const token = sessionStorage.getItem('access_token');
    if (!token) return;

    fetch(getPhotoUrl(photoUrl), { headers: { Authorization: `Bearer ${token}` } })
      .then((res) => (res.ok ? res.blob() : null))
      .then((blob) => {
        if (cancelled || !blob) return;
        objectUrl = URL.createObjectURL(blob);
        setSrc(objectUrl);
      })
      // A photo that cannot be loaded leaves the initials in place (see above); nothing to report.
      .catch(() => undefined);

    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [photoUrl]);

  return src;
}
