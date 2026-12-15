# EPUB Translator

A browser-first EPUB translation web app powered by Cloudflare Workers and SandBase AI.

## Architecture

- EPUB files are opened, parsed, translated, and rebuilt in the user's browser.
- Cloudflare Worker proxies small translation batches to SandBase.
- No D1, KV, R2, server-side file storage, or build step is required.
- The SandBase API key and app password are stored as Worker secrets, never in the repository.
- Default model: `deepseek/deepseek-v4.1-flash:free`.

## Deploy to Cloudflare Workers

1. Connect this GitHub repository to Cloudflare Workers Builds.
2. Keep the project root as the repository root. The included `wrangler.toml` is the configuration.
3. In Worker Settings → Variables and Secrets, add these **Secrets**:
   - `SANDBASE_API_KEY`: your SandBase API key.
   - `APP_PASSWORD`: a strong private password used to protect translation requests.
4. Deploy the Worker.
5. Open the assigned `*.workers.dev` URL and enter the APP_PASSWORD in the app.

Do not put either secret in GitHub, `wrangler.toml`, or frontend code.

## SandBase settings

The model and API base URL are configured in `wrangler.toml`:

- `SANDBASE_BASE_URL`: `https://api.sandbase.ai/v1`
- `SANDBASE_MODEL`: `deepseek/deepseek-v4.1-flash:free`

Change the model only to one enabled for your SandBase account.

## Local development

Install Wrangler and run:

```bash
npm install --save-dev wrangler
npx wrangler dev
```

Set local secrets in a `.dev.vars` file (never commit it):

```ini
SANDBASE_API_KEY=your_sandbase_key
APP_PASSWORD=your_private_password
```

## Current limitations

- The browser must remain open while a translation job runs.
- Pause/resume works within the active page session; it is not a durable cross-device job queue.
- Large books may require many SandBase requests. Provider quotas and rate limits apply.
- The app translates text nodes in spine XHTML documents. It preserves the EPUB archive structure and non-text assets, but complex fixed-layout, scanned, or image-only books are not translated.
- A translation failure stops the current run; the original uploaded file remains unchanged.
