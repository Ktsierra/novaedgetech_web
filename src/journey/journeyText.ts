import aiIcon from '../assets/services/ai.webp';
import launchIcon from '../assets/services/launch.webp';
import mobileIcon from '../assets/services/mobile.webp';
import networkIcon from '../assets/services/network.webp';
import webIcon from '../assets/services/web.webp';
import multicloudShot from '../assets/work/card-multicloud.webp';
import portfolioShot from '../assets/work/card-portfolio.webp';
import siteOpsShot from '../assets/work/card-site-ops.webp';
import skyvaultShot from '../assets/work/card-skyvault.webp';

export interface Service {
  /** a small model of the service */
  icon: string;
  title: string;
  body: string;
  at: number;
}

export interface WorkItem {
  id: string;
  title: string;
  /** one line on what it is */
  blurb: string;
  tags: string[];
  /** IN DEVELOPMENT / DEPLOYED / ... shown in the card's top row */
  status: string;
  /** optional outbound link (opens in a new tab) */
  href?: string;
  /** label of the card's bottom action */
  cta: string;
  /** per-project accent colour */
  accent: string;
  tilt: string;
  at: number;
  /** staggered billboard height on desktop */
  offset: number;
  /** the picture on the card, and what it shows (for people who can't see it) */
  image: string;
  alt: string;
}

export interface Band {
  to: number;
  scale: string;
  status: string;
}

export const CONTACT_EMAIL = 'jose.sierra@novaedgetechnology.com';

/** must match the Google Business Profile exactly */
export const CONTACT_PHONE = { display: '(305) 707-8670', tel: '+13057078670' };
export const GOOGLE_PROFILE = 'https://maps.google.com/maps?cid=3427477623515060148';
export const GOOGLE_REVIEW = 'https://search.google.com/local/writereview?placeid=ChIJH0YcxgJew40RtBc3Mb3YkC8';

export const loaderStatuses = [
  'initializing particle field',
  'compiling universe',
  'igniting the core',
  'charting the route to your desk',
];

export const services: Service[] = [
  { icon: webIcon, title: 'WEB APPLICATIONS', body: 'SaaS platforms, dashboards, internal tools. React, Next.js and Node, typed end to end.', at: 0.49 },
  { icon: mobileIcon, title: 'MOBILE APPLICATIONS', body: 'iOS and Android that feel native. One codebase when it\'s smart, two when it matters.', at: 0.505 },
  { icon: launchIcon, title: 'MVP → LAUNCH', body: 'Idea to shipped in weeks. Design, build, deploy. Then iterate with real users.', at: 0.52 },
  { icon: aiIcon, title: 'AI WORKFLOW INTEGRATION', body: 'AI built into the tools your team already uses: automate repetitive tasks, summarize documents and email, and connect AI assistants to your business data securely.', at: 0.535 },
  { icon: networkIcon, title: 'NETWORK & INFRASTRUCTURE', body: 'Wi-Fi, access control, VoIP and cameras on one stack, plus cloud identity. Designed, deployed, managed.', at: 0.55 },
];

// client work is described without naming clients
export const work: WorkItem[] = [
  { id: 'skyvault', title: 'SKYVAULT', blurb: 'Inventory and parts traceability for aviation repair stations, from receiving to release.', tags: ['AVIATION', 'WEB + MOBILE'], status: 'COMING SOON', accent: '#00E5FF', href: 'https://getskyvault.app', cta: 'GETSKYVAULT.APP', image: skyvaultShot, alt: 'The SkyVault orders screen, with a jet engine fan in front of it', tilt: 'rotateX(3deg) rotateY(6deg)', at: 0.70, offset: 0 },
  { id: 'portfolio', title: 'FOUNDER PORTFOLIO', blurb: 'The engineering behind NovaEdge: open-source work, experiments and the founder\'s track record.', tags: ['PORTFOLIO', 'WEB'], status: 'LIVE', accent: '#A98BFF', href: 'https://ktsierra.github.io/', cta: 'VISIT', image: portfolioShot, alt: 'The founder portfolio site, with a small bonsai in front of it', tilt: 'rotateX(2deg) rotateY(2deg)', at: 0.715, offset: 36 },
  { id: 'unifi', title: 'UNIFIED SITE OPS', blurb: 'End-to-end UniFi rollout: network, door access, intercom and VoIP, environmental sensors and camera security on one console.', tags: ['IT INFRASTRUCTURE', 'ON-SITE'], status: 'DEPLOYED', accent: '#5CF2B8', cta: 'DETAILS ON REQUEST', image: siteOpsShot, alt: 'A model of an office floor with its access points, cameras and doors', tilt: 'rotateX(2deg) rotateY(-2deg)', at: 0.73, offset: 36 },
  { id: 'identity', title: 'MULTICLOUD GOVERNANCE', blurb: 'Links a client\'s AWS data to Microsoft identities and groups, with governance and dynamic workflows built in.', tags: ['MULTICLOUD', 'DATA GOVERNANCE'], status: 'IN PRODUCTION', accent: '#FFB35C', cta: 'DETAILS ON REQUEST', image: multicloudShot, alt: 'An AWS cloud and a Microsoft Entra cloud joined by a lock', tilt: 'rotateX(3deg) rotateY(-6deg)', at: 0.745, offset: 0 },
];

/** the "your project" side card cycles through these */
export const ideas = [
  'a booking app for your clinic',
  'the dashboard your ops team wants',
  'your MVP, shipped in weeks',
  'an inventory system that scans',
  'Wi-Fi that reaches every corner',
  'a customer portal people like',
  'the app your field crew needs',
  'your SaaS, typed end to end',
  'cameras and door access, one console',
  'a marketplace for your niche',
];

/** HUD chapters, keyed by journey progress */
export const bands: Band[] = [
  { to: 0.315, scale: '10²¹ M · GALACTIC SCALE', status: 'TRAVERSING THE ARM' },
  { to: 0.455, scale: '10¹² M · STELLAR SCALE', status: 'SYSTEM ACQUIRED' },
  { to: 0.62, scale: '10⁷ M · PLANETARY SCALE', status: 'ENTERING LOW ORBIT' },
  { to: 0.889, scale: '10⁴ M · SURFACE SCALE', status: 'TOUCHDOWN CONFIRMED' },
  { to: 9, scale: '10⁰ M · YOUR DESK', status: 'DOCKED · SAY HELLO' },
];

export const terminalCode = `$ novaedge new-project

compiling universe........... done
resolving client orbit....... done
opening secure channel....... done

> ready. tell us what we're building:`;

/** scroll-progress targets for nav links */
export const GO = {
  top: 0,
  /** "take the journey" plays the whole trip, galaxy to desk */
  journey: 0.97,
  /** just past the last service reveal (05 at 0.55), so the anchor lands with all five on screen */
  services: 0.565,
  work: 0.76,
  contact: 0.97,
};
