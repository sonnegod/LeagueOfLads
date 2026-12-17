import { useState } from 'react';
import { analyticsOptedOut, setAnalyticsOptOut } from '../utils/siteAnalytics';

export default function PrivacyPolicy() {
  const [optedOut, setOptedOut] = useState(analyticsOptedOut);
  return (
    <div className="ui-page" style={pageStyle}>
      <section className="ui-panel" style={cardStyle}>
        <h1>Privacy Policy</h1>
        <p style={updatedStyle}>Last updated: December 17, 2026</p>

        <p>
          League of Lads uses Steam sign-in, league submissions, and first-party site metrics to
          operate the league and improve the website.
        </p>

        <h2>Information We Collect</h2>
        <p>
          Steam sign-in provides your account identifier and public profile details. A session cookie
          keeps you signed in and expires after 30 days of inactivity. Signing out removes your
          saved login session. Team signups include roster information, MMR values,
          player profile links, and screenshots. MMR screenshots are available only to league admins.
          The site also displays league, team, player, and match statistics.
        </p>
        <p>
          Survey responses are available to league admins. Named surveys include your player name or the name you enter.
          Anonymous surveys omit your name. A survey-specific key helps prevent repeat submissions, and guest surveys use a cookie for that purpose.
        </p>

        <h2>Analytics and Tracking</h2>
        <p>
          Our first-party activity tracker records page-view counts for signed-in players using a
          hashed account identifier, combining activity across browsers. Site managers can match
          this activity to player names to see active days and viewing frequency. We no longer
          issue an anonymous analytics cookie or collect anonymous visits, page categories,
          referral sources, signup progress or feature interactions. Legacy anonymous visitor
          records are removed; signed-in viewing records expire after 90 days. These records do not contain raw Steam
          IDs, IP addresses, URLs, screenshots or form contents. Aggregate API status and response
          time measurements help monitor reliability. These reports are visible only to site managers.
        </p>
        <p>
          Cloudflare provides separate website traffic, performance and security analytics.
          Browser Do Not Track and Global Privacy Control signals disable our first-party viewer
          activity collection. The opt-out below applies to that signed-in activity tracker;
          Cloudflare measurements and aggregate API health monitoring are separate.
        </p>
        <label><input type="checkbox" checked={optedOut} onChange={event => {
          setAnalyticsOptOut(event.target.checked);
          setOptedOut(event.target.checked);
        }} /> Exclude this browser from signed-in viewer activity</label>

        <h2>Data Sharing</h2>
        <p>
          Steam handles authentication. League submissions are used for league administration, and
          roster information is used in public league features. We do not sell analytics information.
        </p>

        <h2>Contact</h2>
        <p>
          If you have questions about this privacy policy, contact the League of Lads administrator.
        </p>
      </section>
    </div>
  );
}

const pageStyle = {
  padding: '2rem',
  color: 'var(--text, #e6e6e6)',
};

const cardStyle = {
  maxWidth: '820px',
  margin: '0 auto',
  padding: '1.5rem',
  border: '1px solid var(--border, #222428)',
  borderRadius: '12px',
  background: 'var(--surface, #121315)',
  lineHeight: 1.6,
};

const updatedStyle = {
  color: 'var(--muted-text, #9aa0b4)',
};
