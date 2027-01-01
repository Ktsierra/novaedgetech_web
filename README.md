# NovaEdge Tech website

A scroll-driven journey from the galaxy to your desk: past a half-built shell round the sun and an asteroid field to a real-time Earth (lit by the actual sun and moon for the visitor's location), down to a city whose sky follows the visitor's local time, and into a window that becomes the laptop on a desk, with the contact form on its screen. Live at [novaedgetechnology.com](https://novaedgetechnology.com).

## Stack
- React + TypeScript + Vite
- three.js, loaded lazily. The page opens in about a second without it; the 3D scenes are then made ready in small steps while the page is at rest (`schedule.ts`). A flight to the next section always leaves at once: if a scene on its way is not ready, it is worked on meanwhile and the flight slows down ahead of it (`flight.ts`). How finely each is drawn is measured on the visitor's graphics card
- The city is drawn by code, with nothing to download: `cityplan.ts` says where things stand (and is tested), `cityshaders.ts` how they look, `city.ts` puts them together
- Models from the NovaEdge kit in `src/assets/models`, as `.glbz`: a binary glTF (meshopt), gzipped, unpacked by `models.ts`. The sun, its shell, the planets and the asteroids are pictures of theirs (`src/assets/space`), drawn with the galaxy (`system.ts`)
- Every scene has something plainer under it, for a browser without WebGL or a download that fails
- Vercel functions: `api/contact.js` (Resend email) and `api/geo.js` (IP geolocation from Vercel headers)

## Scripts
- `npm run dev`: local dev server
- `npm run build`: tests, typecheck, then production build
- `npm run lint`

Contact email needs `RESEND_API_KEY` (set in Vercel, Production).

Scrolling: one gesture (wheel, trackpad, key or swipe) flies to the next section (`src/journey/steps.ts`). In the address:
- `?steps=off` turns that off: the page scrolls by hand through the whole journey.
- `?steps=1.3` makes the flights longer (`0.8`: shorter), to try a pace.
- `?loadreport` shows how the load, and each flight after it, ran on the device, as text to copy.

Contact form spam protection:
- Always on: a hidden trap field (a submission that fills it in is dropped) and a rule that a message must be more than a number.
- [Cloudflare Turnstile](https://developers.cloudflare.com/turnstile/) is on when the deployment has both `VITE_TURNSTILE_SITE_KEY` (the widget's public site key, built into the page) and `TURNSTILE_SECRET_KEY` (its secret, read by `api/contact.js`). With either one missing the check is skipped, so the form keeps working. Set both in Vercel (Production), then redeploy: the site key is read at build time.
- The widget's hostnames in Cloudflare must include the domains the site is served from. For local runs Cloudflare publishes test keys that always pass (site key `1x00000000000000000000AA`, secret `1x0000000000000000000000000000000AA`).

## Credits
Earth and moon imagery: NASA. AWS Architecture Icons (CC BY-ND 2.0). Microsoft Entra icon © Microsoft.

## License
Apache License 2.0
