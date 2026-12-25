# Private hosting (Cloudflare Workers)

Serves `../web` and the sensor endpoint to holders of a private link. Everything else gets a locked page. Live: PurpleAir through `src/purpleair.js`, for any place, with AirNow and the model from their real services. Synthetic mode exists only for local tests (`MODE:synthetic`); the two never share storage, pages or responses.

- **Links** look like `https://<host>/#k=<key>`. Browsers don't send the part after `#`, so the key is not in request addresses or logs. The locked page posts it once, in a request body, and gets a 400-day cookie that renews on every visit. The link stays in the address bar on purpose: it is what Add to Home Screen saves. Don't add a web manifest with a `start_url`; it would replace it.
- **Secrets** `LINK_1` and `LINK_2` hold only a SHA-256 of each key. Changing or deleting one ends that link and its open sessions at once. With neither set, nobody gets in. Never put a key or a hash in this repo.
- **Sensor cache**: one Durable Object runs `web/js/sensors.js` with durable storage. It works only when a page asks. No schedule, no alarm.
- **PurpleAir key**: the secret `PURPLEAIR_KEY`. Without it, sensors read as not connected and nothing is spent.
- **Spending**: nothing is requested unless a page asks, held readings last ten minutes, browsing the map asks for nothing, sensors with no usable data are skipped for a day, and `DAILY_CAP` stops requests at an estimated 40,000 points a day (about 20 new places), finishing a reading already begun. `/report` shows actual points used, freshness, which sensors qualified and the trend check. It has no sensor ids, positions or keys.
- **Logs**: Worker logging is off in `wrangler.jsonc`. Don't log requests; addresses can hold coordinates.
- **Isolation**: its own Worker and storage, no custom domain, routes or shared bindings.

```
npm install
npm test        # end to end on the local Cloudflare runtime; needs the root npm install and a Chromium (PW_CHROMIUM)
npm run dev
```

Cloudflare builds this folder: root directory `private`, branch `preview/slice-1-now`, deploy command `npx wrangler deploy`, no build command.
