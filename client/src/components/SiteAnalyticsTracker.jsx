import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { isViewerPage, configureSiteAnalytics, trackViewerActivity } from '../utils/siteAnalytics';

export default function SiteAnalyticsTracker() {
  const { user, loading } = useAuth();
  const { pathname, search, key } = useLocation();
  const lastView = useRef(null);
  const [preferenceVersion, setPreferenceVersion] = useState(0);
  const excluded = loading || !user || Boolean(user.isAdmin || user.isSiteManager)
    || !isViewerPage(pathname)
    || (pathname.startsWith('/signup/') && new URLSearchParams(search).get('preview') === '1');
  useEffect(() => {
    let active = true;
    configureSiteAnalytics(excluded,user?.id).then(allowed => {
      if (!active || !allowed) return;
      // StrictMode/auth updates do not count as additional navigations.
      const view=`${user.id}:${key}:${pathname}`;
      if (lastView.current !== view) {
        lastView.current = view;
        trackViewerActivity();
      }
    });
    return () => { active = false; };
  }, [excluded, key, pathname, preferenceVersion, user?.id]);
  useEffect(() => {
    const preferenceChanged = () => setPreferenceVersion(value => value + 1);
    window.addEventListener('lads-analytics-preference', preferenceChanged);
    window.addEventListener('storage', preferenceChanged);
    return () => {
      window.removeEventListener('lads-analytics-preference', preferenceChanged);
      window.removeEventListener('storage', preferenceChanged);
    };
  }, []);
  return null;
}
