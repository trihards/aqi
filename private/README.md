# Private hosting (Cloudflare Workers)

Serves `../web` and the sensor endpoint to holders of a private link. Everything else gets a locked page. Synthetic data only for now; PurpleAir is not connected.

- **Links** look like `https://<host>/#k=<key>`. Browsers don't send the part after `#`, so the key is not in request addresses or logs. The locked page posts it once, in a request body, and gets a 400-day cookie that renews on every visit. The link stays in the address bar on purpose: it is what Add to Home Screen saves. Don't add a web manifest with a `start_url`; it would replace it.
- **Secrets** `LINK_1` and `LINK_2` hold only a SHA-256 of each key. They are saved as *build* secrets (Settings > Build > Variables and secrets); `deploy.mjs` passes them to the app. Changing or deleting one and running a new build ends that link and its open sessions when the build goes live, about a minute. With neither set, nobody gets in. Never put a key or a hash in this repo.
- **Sensor cache**: one Durable Object runs `web/js/sensors.js` with durable storage. It works only when a page asks. No schedule, no alarm.
- **Logs**: Worker logging is off in `wrangler.jsonc`. Don't log requests; addresses can hold coordinates.
- **Isolation**: its own Worker and storage, no custom domain, routes or shared bindings.

```
npm install
npm test        # end to end on the local Cloudflare runtime; needs the root npm install and a Chromium (PW_CHROMIUM)
npm run dev
```

Cloudflare builds this folder: root directory `private`, branch `preview/slice-1-now`, deploy command `npm run deploy`, no build command.
